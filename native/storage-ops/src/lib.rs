mod cursor;
mod search;
mod snippet;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use rusqlite::Connection;

use search::{SearchItem, SearchQuery, SearchResponse, execute_message_search, open_readonly_connection};

#[napi(object)]
#[derive(Debug, Clone)]
pub struct MessageSearchQuery {
    pub q: String,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
    pub created_at_from: Option<String>,
    pub topic_id: Option<String>,
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageSearchItem {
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

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageSearchResult {
    pub items: Vec<MessageSearchItem>,
    pub next_cursor: Option<String>,
}

impl From<MessageSearchQuery> for SearchQuery {
    fn from(value: MessageSearchQuery) -> Self {
        Self {
            q: value.q,
            cursor: value.cursor,
            limit: value.limit,
            created_at_from: value.created_at_from,
            topic_id: value.topic_id,
        }
    }
}

impl From<SearchItem> for MessageSearchItem {
    fn from(value: SearchItem) -> Self {
        Self {
            message_id: value.message_id,
            topic_id: value.topic_id,
            topic_name: value.topic_name,
            topic_assistant_id: value.topic_assistant_id,
            role: value.role,
            topic_created_at: value.topic_created_at,
            topic_updated_at: value.topic_updated_at,
            snippet: value.snippet,
            created_at: value.created_at,
        }
    }
}

impl From<SearchResponse> for MessageSearchResult {
    fn from(value: SearchResponse) -> Self {
        Self {
            items: value.items.into_iter().map(Into::into).collect(),
            next_cursor: value.next_cursor,
        }
    }
}

/// Stateless read-only message search opening and closing the SQLite database per call.
#[napi]
pub fn search_messages(db_path: String, query: MessageSearchQuery) -> Result<MessageSearchResult> {
    let conn = open_readonly_connection(&db_path).map_err(Error::from_reason)?;
    let result = execute_message_search(&conn, &query.into()).map_err(Error::from_reason)?;
    Ok(result.into())
}

pub struct SearchMessagesTask {
    db_path: String,
    query: SearchQuery,
}

#[napi]
impl Task for SearchMessagesTask {
    type Output = SearchResponse;
    type JsValue = MessageSearchResult;

    fn compute(&mut self) -> Result<Self::Output> {
        let conn = open_readonly_connection(&self.db_path).map_err(Error::from_reason)?;
        execute_message_search(&conn, &self.query).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into())
    }
}

/// Non-blocking read-only message search running on libuv's background thread pool.
#[napi]
pub fn search_messages_async(db_path: String, query: MessageSearchQuery) -> AsyncTask<SearchMessagesTask> {
    AsyncTask::new(SearchMessagesTask {
        db_path,
        query: query.into(),
    })
}

/// Reusable read-only SQLite handle for repeated message search queries.
#[napi]
pub struct StorageOpsReader {
    conn: Option<Connection>,
}

#[napi]
impl StorageOpsReader {
    #[napi(constructor)]
    pub fn new(db_path: String) -> Result<Self> {
        let conn = open_readonly_connection(&db_path).map_err(Error::from_reason)?;
        Ok(Self { conn: Some(conn) })
    }

    #[napi]
    pub fn search_messages(&self, query: MessageSearchQuery) -> Result<MessageSearchResult> {
        let conn = self
            .conn
            .as_ref()
            .ok_or_else(|| Error::from_reason("StorageOpsReader is closed"))?;
        let result = execute_message_search(conn, &query.into()).map_err(Error::from_reason)?;
        Ok(result.into())
    }

    #[napi]
    pub fn close(&mut self) {
        self.conn.take();
    }
}

#[napi]
pub fn split_keywords_to_terms(keywords: String) -> Vec<String> {
    snippet::split_keywords_to_terms(&keywords)
}

#[napi]
pub fn strip_markdown_formatting(text: String) -> String {
    snippet::strip_markdown_formatting(&text)
}

#[napi]
pub fn build_search_snippet(text: String, terms: Vec<String>) -> String {
    snippet::build_search_snippet(&text, &terms)
}
