use crate::tokenx::is_js_whitespace;

const BOUNDARY_MIN_RATIO: f64 = 0.5;
const PREFERRED_BOUNDARIES: &[&str] = &[
    "\n\n", "\n", "。", "！", "？", ". ", "! ", "? ", "；", "; ", "，", ", ", " ",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChunkRecord {
    pub unit_index: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub text: String,
}

/// Maps UTF-16 code-unit offsets into UTF-8 byte offsets in `content`.
/// Each entry encodes `(byte_offset << 1) | is_low_surrogate`, making the table
/// strictly increasing so both forward (`O(1)`) and reverse (`O(log N)`) lookups work.
struct Utf16Index<'a> {
    text: &'a str,
    table: Vec<usize>,
}

impl<'a> Utf16Index<'a> {
    fn new(text: &'a str) -> Self {
        let mut table = Vec::with_capacity(text.len() + 1);
        for (byte_idx, ch) in text.char_indices() {
            table.push(byte_idx << 1);
            if ch.len_utf16() == 2 {
                table.push((byte_idx << 1) | 1);
            }
        }
        table.push(text.len() << 1);
        Self { text, table }
    }

    #[inline]
    fn utf16_len(&self) -> usize {
        self.table.len() - 1
    }

    #[inline]
    fn clamp_surrogate_boundary(&self, index: usize) -> usize {
        if index == 0 || index >= self.utf16_len() {
            return index;
        }
        if (self.table[index] & 1) == 1 {
            index - 1
        } else {
            index
        }
    }

    #[inline]
    fn byte_offset(&self, utf16_index: usize) -> usize {
        self.table[utf16_index] >> 1
    }

    #[inline]
    fn slice(&self, start: usize, end: usize) -> &'a str {
        let start_byte = self.byte_offset(start);
        let end_byte = self.byte_offset(end);
        &self.text[start_byte..end_byte]
    }

    #[inline]
    fn byte_to_utf16(&self, byte_offset: usize) -> usize {
        self.table
            .binary_search(&(byte_offset << 1))
            .expect("UTF-8 char boundary must exist in UTF-16 index table")
    }

    fn trim_range(&self, start: usize, end: usize) -> Option<(usize, usize, &'a str)> {
        if start >= end {
            return None;
        }
        let s = self.slice(start, end);
        let mut trimmed_start = start;
        let mut byte_start = self.byte_offset(start);
        for ch in s.chars() {
            if !is_js_whitespace(ch) {
                break;
            }
            trimmed_start += ch.len_utf16();
            byte_start += ch.len_utf8();
        }
        if trimmed_start >= end {
            return None;
        }

        let mut trimmed_end = end;
        let mut byte_end = self.byte_offset(end);
        for ch in self.text[byte_start..byte_end].chars().rev() {
            if !is_js_whitespace(ch) {
                break;
            }
            trimmed_end -= ch.len_utf16();
            byte_end -= ch.len_utf8();
        }

        if trimmed_start >= trimmed_end {
            return None;
        }
        Some((trimmed_start, trimmed_end, &self.text[byte_start..byte_end]))
    }

    fn find_preferred_boundary(&self, start: usize, hard_end: usize) -> usize {
        let min_end = start
            + (((hard_end.saturating_sub(start)) as f64 * BOUNDARY_MIN_RATIO).floor() as usize)
                .max(1);
        if min_end >= hard_end {
            return hard_end;
        }

        // Preferred boundaries are all BMP strings, so they can never start on a low surrogate.
        let search_start_u16 = if (self.table[min_end] & 1) == 1 {
            min_end + 1
        } else {
            min_end
        };
        if search_start_u16 >= hard_end {
            return hard_end;
        }

        let search_start_byte = self.byte_offset(search_start_u16);
        let hard_end_byte = self.byte_offset(hard_end);
        let window = &self.text[search_start_byte..hard_end_byte];

        for boundary in PREFERRED_BOUNDARIES {
            if let Some(rel_byte) = window.rfind(boundary) {
                let end_byte = search_start_byte + rel_byte + boundary.len();
                return self.byte_to_utf16(end_byte);
            }
        }
        hard_end
    }
}

pub fn refine_chunks_by_token_limit<E, F>(
    content_text: &str,
    input_chunks: &[ChunkRecord],
    max_tokens_raw: f64,
    overlap_tokens_raw: f64,
    mut count_tokens: F,
) -> Result<Vec<ChunkRecord>, E>
where
    F: FnMut(&str) -> Result<f64, E>,
{
    let max_tokens = (max_tokens_raw.floor() as i64).max(1) as f64;
    let overlap_tokens = (overlap_tokens_raw.floor() as i64)
        .min((max_tokens as i64) - 1)
        .max(0) as f64;

    let mut out = Vec::with_capacity(input_chunks.len());
    let mut index_opt: Option<Utf16Index<'_>> = None;

    for chunk in input_chunks {
        if count_tokens(&chunk.text)? <= max_tokens {
            out.push(ChunkRecord {
                unit_index: out.len(),
                char_start: chunk.char_start,
                char_end: chunk.char_end,
                text: chunk.text.clone(),
            });
            continue;
        }

        let index = index_opt.get_or_insert_with(|| Utf16Index::new(content_text));
        let ranges = split_chunk_by_token_limit(
            index,
            chunk.char_start,
            chunk.char_end,
            max_tokens,
            overlap_tokens,
            &mut count_tokens,
        )?;
        for (start, end) in ranges {
            out.push(ChunkRecord {
                unit_index: out.len(),
                char_start: start,
                char_end: end,
                text: index.slice(start, end).to_string(),
            });
        }
    }

    Ok(out)
}

fn split_chunk_by_token_limit<E, F>(
    index: &Utf16Index<'_>,
    chunk_start: usize,
    chunk_end: usize,
    max_tokens: f64,
    overlap_tokens: f64,
    count_tokens: &mut F,
) -> Result<Vec<(usize, usize)>, E>
where
    F: FnMut(&str) -> Result<f64, E>,
{
    let mut ranges = Vec::new();
    let mut cursor = chunk_start;

    while cursor < chunk_end {
        let end = find_token_limited_end(index, cursor, chunk_end, max_tokens, count_tokens)?;
        let range = index.trim_range(cursor, end);
        if let Some((r_start, r_end, _)) = range {
            ranges.push((r_start, r_end));
        }

        if end >= chunk_end {
            break;
        }

        let next_cursor = match range {
            Some((r_start, r_end, _)) if overlap_tokens > 0.0 => {
                find_overlap_start(index, r_start, r_end, overlap_tokens, count_tokens)?
            }
            _ => end,
        };
        cursor = if next_cursor > cursor { next_cursor } else { end };
    }

    Ok(ranges)
}

fn find_token_limited_end<E, F>(
    index: &Utf16Index<'_>,
    start: usize,
    limit: usize,
    max_tokens: f64,
    count_tokens: &mut F,
) -> Result<usize, E>
where
    F: FnMut(&str) -> Result<f64, E>,
{
    if let Some((_, _, full_text)) = index.trim_range(start, limit) {
        if count_tokens(full_text)? <= max_tokens {
            return Ok(limit);
        }
    }

    let mut low = (start + 1) as isize;
    if index.clamp_surrogate_boundary(low as usize) == start {
        low += 1;
    }
    let mut high = limit as isize;
    let mut best = low as usize;

    while low <= high {
        let mid = ((low + high) / 2) as usize;
        let end = index.clamp_surrogate_boundary(mid);
        let fits = match index.trim_range(start, end) {
            None => true,
            Some((_, _, candidate_text)) => count_tokens(candidate_text)? <= max_tokens,
        };
        if fits {
            best = end;
            low = (mid as isize) + 1;
        } else {
            high = (mid as isize) - 1;
        }
    }

    Ok(index.find_preferred_boundary(start, best))
}

fn find_overlap_start<E, F>(
    index: &Utf16Index<'_>,
    start: usize,
    end: usize,
    overlap_tokens: f64,
    count_tokens: &mut F,
) -> Result<usize, E>
where
    F: FnMut(&str) -> Result<f64, E>,
{
    let mut low = start as isize;
    let mut high = end as isize;
    let mut best = end;

    while low <= high {
        let mid = ((low + high) / 2) as usize;
        let overlap_start = index.clamp_surrogate_boundary(mid);
        let fits = match index.trim_range(overlap_start, end) {
            None => true,
            Some((_, _, candidate_text)) => count_tokens(candidate_text)? <= overlap_tokens,
        };
        if fits {
            best = overlap_start;
            high = (mid as isize) - 1;
        } else {
            low = (mid as isize) + 1;
        }
    }

    Ok(best)
}

#[cfg(test)]
mod tests {
    use std::convert::Infallible;

    use super::*;
    use crate::tokenx::estimate_tokenx;

    fn count_chars(s: &str) -> Result<f64, Infallible> {
        Ok(s.encode_utf16().count() as f64)
    }

    fn count_codepoints(s: &str) -> Result<f64, Infallible> {
        Ok(s.chars().count() as f64)
    }

    #[test]
    fn keeps_chunks_within_limit_and_renumbers() {
        let content = "alpha\n\nbeta";
        let input = vec![
            ChunkRecord {
                unit_index: 4,
                char_start: 0,
                char_end: 5,
                text: "alpha".to_string(),
            },
            ChunkRecord {
                unit_index: 9,
                char_start: 7,
                char_end: 11,
                text: "beta".to_string(),
            },
        ];
        let out = refine_chunks_by_token_limit(content, &input, 5.0, 1.0, count_chars).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].unit_index, 0);
        assert_eq!(out[0].text, "alpha");
        assert_eq!(out[1].unit_index, 1);
        assert_eq!(out[1].text, "beta");
    }

    #[test]
    fn preserves_surrogate_pairs_on_codepoint_counter() {
        let content = "A𠮷😀BC𠮷D";
        let utf16_len = content.encode_utf16().count();
        let input = vec![ChunkRecord {
            unit_index: 0,
            char_start: 0,
            char_end: utf16_len,
            text: content.to_string(),
        }];
        let out =
            refine_chunks_by_token_limit(content, &input, 2.0, 1.0, count_codepoints).unwrap();
        let texts: Vec<&str> = out.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["A𠮷", "𠮷😀", "😀B", "BC", "C𠮷", "𠮷D"]);
    }

    #[test]
    fn splits_with_builtin_tokenx() {
        let content = "第一句内容很长。第二句内容也很长！第三句内容继续变长？";
        let utf16_len = content.encode_utf16().count();
        let input = vec![ChunkRecord {
            unit_index: 0,
            char_start: 0,
            char_end: utf16_len,
            text: content.to_string(),
        }];
        let out = refine_chunks_by_token_limit(content, &input, 10.0, 2.0, |s| {
            Ok::<f64, Infallible>(estimate_tokenx(s) as f64)
        })
        .unwrap();
        assert!(out.len() > 1);
        for chunk in &out {
            assert!(estimate_tokenx(&chunk.text) <= 10);
        }
    }
}
