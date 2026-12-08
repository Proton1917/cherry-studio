use std::time::Duration;

use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags, params_from_iter};

use crate::cursor::{
    NumericKey, SearchCursor, decode_search_cursor, encode_search_cursor, parse_iso_timestamp_ms, timestamp_to_iso,
};
use crate::snippet::{
    build_search_snippet_from_plain, compile_substring_regexes, matches_all_regexes, split_keywords_to_terms,
    strip_markdown_formatting,
};

const DEFAULT_FTS_SEARCH_LIMIT: usize = 500;
const FTS_SEARCH_CHUNK_SIZE: usize = 200;
const FTS_SEARCH_MAX_CANDIDATES: usize = 5_000;

#[derive(Debug, Clone)]
pub struct SearchQuery {
    pub q: String,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
    pub created_at_from: Option<String>,
    pub topic_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchItem {
    pub message_id: String,
    pub topic_id: String,
    pub topic_name: String,
    pub topic_assistant_id: Option<String>,
    pub role: Option<String>,
    pub topic_created_at: String,
    pub topic_updated_at: String,
    pub snippet: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResponse {
    pub items: Vec<SearchItem>,
    pub next_cursor: Option<String>,
}

struct MessageSearchRow {
    id: String,
    topic_id: String,
    topic_name: String,
    topic_assistant_id: Option<String>,
    role: String,
    topic_created_at: i64,
    topic_updated_at: i64,
    searchable_text: String,
    created_at: i64,
}

struct MappedResult {
    item: SearchItem,
    sort_created_at: i64,
    sort_id: String,
}

fn coerce_topic_message_search_role(role: &str) -> Option<String> {
    match role {
        "user" | "assistant" => Some(role.to_string()),
        _ => None,
    }
}

pub fn open_readonly_connection(db_path: &str) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open SQLite database '{db_path}': {e}"))?;
    conn.busy_timeout(Duration::from_millis(5_000))
        .map_err(|e| format!("Failed to set busy_timeout: {e}"))?;
    Ok(conn)
}

pub fn execute_message_search(conn: &Connection, query: &SearchQuery) -> Result<SearchResponse, String> {
    let terms = split_keywords_to_terms(&query.q);
    if terms.is_empty() {
        return Ok(SearchResponse {
            items: Vec::new(),
            next_cursor: None,
        });
    }

    let limit = query.limit.map(|v| v as usize).unwrap_or(DEFAULT_FTS_SEARCH_LIMIT);
    let fetch_limit = limit + 1;
    let regexes = compile_substring_regexes(&terms);

    let initial_cursor: Option<SearchCursor> = match &query.cursor {
        Some(raw) => Some(decode_search_cursor(raw)?),
        None => None,
    };
    let created_at_from_ms = query
        .created_at_from
        .as_deref()
        .and_then(parse_iso_timestamp_ms);

    // Mirrors MessageService.search: trigram FTS5 cannot index <3-codepoint terms,
    // and single-topic searches are narrower via message_topic_created_idx.
    let use_direct_message_scan =
        query.topic_id.is_some() || terms.iter().all(|term| term.chars().count() < 3);

    let mut sql = String::from(
        "SELECT \
            message.id, \
            message.topic_id, \
            t.name, \
            t.assistant_id, \
            message.role, \
            t.created_at, \
            t.updated_at, \
            message.searchable_text, \
            message.created_at \
         FROM message ",
    );
    if !use_direct_message_scan {
        sql.push_str("JOIN message_fts fts ON message.fts_rowid = fts.rowid ");
    }
    sql.push_str(
        "JOIN topic t ON t.id = message.topic_id \
         WHERE message.deleted_at IS NULL \
           AND t.deleted_at IS NULL \
           AND message.searchable_text != ''",
    );

    if query.topic_id.is_some() {
        sql.push_str(" AND message.topic_id = ?");
    }
    if created_at_from_ms.is_some() {
        sql.push_str(" AND message.created_at >= ?");
    }
    let like_column = if use_direct_message_scan {
        "message.searchable_text"
    } else {
        "fts.searchable_text"
    };
    for _ in &terms {
        sql.push_str(" AND ");
        sql.push_str(like_column);
        sql.push_str(" LIKE ?");
    }

    let sql_without_cursor = format!(
        "{sql} ORDER BY message.created_at DESC, message.id DESC LIMIT {FTS_SEARCH_CHUNK_SIZE}"
    );
    let sql_with_cursor = format!(
        "{sql} AND (message.created_at, message.id) < (?, ?) ORDER BY message.created_at DESC, message.id DESC LIMIT {FTS_SEARCH_CHUNK_SIZE}"
    );

    let mut stmt_without_cursor = conn
        .prepare(&sql_without_cursor)
        .map_err(|e| format!("Failed to prepare message search query: {e}"))?;
    let mut stmt_with_cursor = conn
        .prepare(&sql_with_cursor)
        .map_err(|e| format!("Failed to prepare paginated message search query: {e}"))?;

    let mut base_params: Vec<Value> = Vec::with_capacity(terms.len() + 4);
    if let Some(ref topic_id) = query.topic_id {
        base_params.push(Value::Text(topic_id.clone()));
    }
    if let Some(from_ms) = created_at_from_ms {
        base_params.push(Value::Integer(from_ms));
    }
    for term in &terms {
        base_params.push(Value::Text(format!("%{term}%")));
    }

    let mut scan_cursor: Option<SearchCursor> = None;
    let mut scanned_candidates: usize = 0;
    let mut results: Vec<MappedResult> = Vec::with_capacity(fetch_limit.min(64));

    while results.len() < fetch_limit {
        let effective_cursor = scan_cursor.as_ref().or(initial_cursor.as_ref());

        let rows: Vec<MessageSearchRow> = if let Some(cur) = effective_cursor {
            let mut params = base_params.clone();
            match cur.created_at {
                NumericKey::Int(v) => params.push(Value::Integer(v)),
                NumericKey::Float(v) => params.push(Value::Real(v)),
            }
            params.push(Value::Text(cur.id.clone()));

            let mapped = stmt_with_cursor
                .query_map(params_from_iter(params), row_from_sqlite)
                .map_err(|e| format!("Failed to execute message search query: {e}"))?;
            mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| format!("Failed to read message search row: {e}"))?
        } else {
            let mapped = stmt_without_cursor
                .query_map(params_from_iter(base_params.iter()), row_from_sqlite)
                .map_err(|e| format!("Failed to execute message search query: {e}"))?;
            mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| format!("Failed to read message search row: {e}"))?
        };

        if rows.is_empty() {
            break;
        }
        scanned_candidates += rows.len();

        if let Some(last) = rows.last() {
            scan_cursor = Some(SearchCursor {
                created_at: NumericKey::Int(last.created_at),
                id: last.id.clone(),
            });
        }

        for row in rows {
            if row.searchable_text.is_empty() {
                continue;
            }
            let plain_text = strip_markdown_formatting(&row.searchable_text);
            if !matches_all_regexes(&plain_text, &regexes) {
                continue;
            }
            let snippet = build_search_snippet_from_plain(&plain_text, &regexes);
            results.push(MappedResult {
                item: SearchItem {
                    message_id: row.id.clone(),
                    topic_id: row.topic_id,
                    topic_name: row.topic_name,
                    topic_assistant_id: row.topic_assistant_id,
                    role: coerce_topic_message_search_role(&row.role),
                    topic_created_at: timestamp_to_iso(row.topic_created_at),
                    topic_updated_at: timestamp_to_iso(row.topic_updated_at),
                    snippet,
                    created_at: timestamp_to_iso(row.created_at),
                },
                sort_created_at: row.created_at,
                sort_id: row.id,
            });
            if results.len() >= fetch_limit {
                break;
            }
        }

        if scanned_candidates >= FTS_SEARCH_MAX_CANDIDATES && results.len() < fetch_limit {
            break;
        }
    }

    let has_more = results.len() > limit;
    results.truncate(limit);
    let next_cursor = if has_more {
        results
            .last()
            .map(|r| encode_search_cursor(r.sort_created_at, &r.sort_id))
    } else {
        None
    };

    Ok(SearchResponse {
        items: results.into_iter().map(|r| r.item).collect(),
        next_cursor,
    })
}

fn row_from_sqlite(row: &rusqlite::Row<'_>) -> rusqlite::Result<MessageSearchRow> {
    Ok(MessageSearchRow {
        id: row.get(0)?,
        topic_id: row.get(1)?,
        topic_name: row.get(2)?,
        topic_assistant_id: row.get(3)?,
        role: row.get(4)?,
        topic_created_at: row.get(5)?,
        topic_updated_at: row.get(6)?,
        searchable_text: row.get(7)?,
        created_at: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trigram_fts5_works_with_bundled_sqlite() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE topic (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL DEFAULT '',
                assistant_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE TABLE message (
                id TEXT PRIMARY KEY,
                topic_id TEXT NOT NULL,
                role TEXT NOT NULL,
                searchable_text TEXT NOT NULL DEFAULT '',
                fts_rowid INTEGER UNIQUE,
                created_at INTEGER NOT NULL,
                deleted_at INTEGER
            );
            CREATE VIRTUAL TABLE message_fts USING fts5(
                searchable_text,
                content='message',
                content_rowid='fts_rowid',
                tokenize='trigram'
            );
            INSERT INTO topic VALUES ('t1', 'Demo', 'a1', 100, 200, NULL);
            INSERT INTO message VALUES ('m1', 't1', 'assistant', 'Save 50% off with **needle** 🚀', 1, 300, NULL);
            INSERT INTO message_fts(rowid, searchable_text) VALUES (1, 'Save 50% off with **needle** 🚀');",
        )
        .unwrap();

        let res = execute_message_search(
            &conn,
            &SearchQuery {
                q: "50% needle".to_string(),
                cursor: None,
                limit: Some(10),
                created_at_from: None,
                topic_id: None,
            },
        )
        .unwrap();
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].message_id, "m1");
        assert_eq!(res.items[0].snippet, "Save 50% off with needle 🚀");
        assert_eq!(res.items[0].created_at, "1970-01-01T00:00:00.300Z");
        assert_eq!(res.next_cursor, None);
    }
}
