mod ranking;
mod token_limit;
mod tokenx;

use std::convert::Infallible;

use napi::bindgen_prelude::*;
use napi_derive::napi;

use ranking::RerankScoreInput;
use token_limit::ChunkRecord;

#[napi(object)]
#[derive(Debug, Clone)]
pub struct JsKnowledgeContentChunk {
    pub unit_index: u32,
    pub char_start: u32,
    pub char_end: u32,
    pub text: String,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct JsChunkedKnowledgeContent {
    pub content_text: String,
    pub chunks: Vec<JsKnowledgeContentChunk>,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct JsRrfEntry {
    pub unit_id: String,
    pub score: f64,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct JsRerankScoreInput {
    pub original_index: u32,
    pub score: Option<f64>,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct JsMergedRerankItem {
    pub original_index: u32,
    pub score: f64,
    pub rank: u32,
}

#[napi]
pub fn estimate_tokenx(text: String) -> u32 {
    tokenx::estimate_tokenx(&text) as u32
}

/// Refines chunks so each chunk stays within `max_tokens` (using built-in `tokenx`
/// when `count_tokens` is omitted, or calling the provided synchronous JS callback).
#[napi]
pub fn refine_chunks_by_token_limit(
    chunked: JsChunkedKnowledgeContent,
    max_tokens: f64,
    overlap_tokens: f64,
    count_tokens: Option<Function<'_, String, f64>>,
) -> Result<JsChunkedKnowledgeContent> {
    let utf16_len = chunked.content_text.encode_utf16().count();
    let mut input_chunks = Vec::with_capacity(chunked.chunks.len());
    for c in chunked.chunks {
        let char_start = c.char_start as usize;
        let char_end = c.char_end as usize;
        if char_start > char_end || char_end > utf16_len {
            return Err(Error::from_reason(format!(
                "Invalid chunk UTF-16 range [{char_start}, {char_end}) for content length {utf16_len}"
            )));
        }
        input_chunks.push(ChunkRecord {
            unit_index: c.unit_index as usize,
            char_start,
            char_end,
            text: c.text,
        });
    }

    let refined = match count_tokens {
        Some(callback) => token_limit::refine_chunks_by_token_limit(
            &chunked.content_text,
            &input_chunks,
            max_tokens,
            overlap_tokens,
            |s| callback.call(s.to_string()),
        )?,
        None => {
            let res: std::result::Result<Vec<ChunkRecord>, Infallible> =
                token_limit::refine_chunks_by_token_limit(
                    &chunked.content_text,
                    &input_chunks,
                    max_tokens,
                    overlap_tokens,
                    |s| Ok(tokenx::estimate_tokenx(s) as f64),
                );
            res.unwrap()
        }
    };

    Ok(JsChunkedKnowledgeContent {
        content_text: chunked.content_text,
        chunks: refined
            .into_iter()
            .map(|c| JsKnowledgeContentChunk {
                unit_index: c.unit_index as u32,
                char_start: c.char_start as u32,
                char_end: c.char_end as u32,
                text: c.text,
            })
            .collect(),
    })
}

#[napi]
pub fn fuse_with_rrf_ids(
    vector_unit_ids: Vec<String>,
    bm25_unit_ids: Vec<String>,
    alpha: f64,
    top_k: u32,
) -> Vec<JsRrfEntry> {
    ranking::fuse_rrf_ids(&vector_unit_ids, &bm25_unit_ids, alpha, top_k as usize)
        .into_iter()
        .map(|e| JsRrfEntry {
            unit_id: e.unit_id,
            score: e.score,
        })
        .collect()
}

#[napi]
pub fn merge_rerank_order(
    result_count: u32,
    rerank_results: Vec<JsRerankScoreInput>,
    default_score: f64,
) -> Vec<JsMergedRerankItem> {
    let inputs: Vec<RerankScoreInput> = rerank_results
        .into_iter()
        .map(|r| RerankScoreInput {
            original_index: r.original_index as usize,
            score: r.score,
        })
        .collect();

    ranking::merge_rerank_order(result_count as usize, &inputs, default_score)
        .into_iter()
        .map(|item| JsMergedRerankItem {
            original_index: item.original_index as u32,
            score: item.score,
            rank: item.rank as u32,
        })
        .collect()
}
