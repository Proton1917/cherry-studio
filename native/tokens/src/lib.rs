mod splitter;
mod tokenx;

use std::sync::Once;

use bpe_openai::o200k_base;
use napi_derive::napi;

static WARMUP_ONCE: Once = Once::new();

#[napi]
pub fn warmup_o200k() {
    WARMUP_ONCE.call_once(|| {
        std::thread::spawn(|| {
            let _ = o200k_base();
        });
    });
}

#[napi]
pub fn count_o200k(text: String) -> u32 {
    if text.is_empty() {
        return 0;
    }
    o200k_base().count(&text) as u32
}

#[napi]
pub fn count_o200k_batch(texts: Vec<String>) -> u32 {
    let bpe = o200k_base();
    let mut total: usize = 0;
    for text in &texts {
        if !text.is_empty() {
            total += bpe.count(text);
        }
    }
    total as u32
}

#[napi]
pub fn count_tokenx(text: String) -> u32 {
    tokenx::estimate_tokenx(&text) as u32
}

#[napi]
pub fn count_tokenx_batch(texts: Vec<String>) -> u32 {
    let mut total: usize = 0;
    for text in &texts {
        if !text.is_empty() {
            total += tokenx::estimate_tokenx(text);
        }
    }
    total as u32
}

#[napi]
pub fn split_text_offsets(
    text: String,
    chunk_size: f64,
    chunk_overlap: f64,
    separator: Option<String>,
    structured: bool,
) -> Vec<u32> {
    splitter::split_text_offsets(
        &text,
        chunk_size,
        chunk_overlap,
        separator.as_deref(),
        structured,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_string_returns_zero() {
        assert_eq!(count_o200k(String::new()), 0);
        assert_eq!(count_o200k_batch(vec![]), 0);
        assert_eq!(count_o200k_batch(vec![String::new(), String::new()]), 0);
    }

    #[test]
    fn counts_special_token_literals_as_ordinary_text() {
        for literal in [
            "<|im_start|>",
            "<|im_end|>",
            "<|endoftext|>",
            "<|endofturn|>",
            "<|endofmessage|>",
        ] {
            let literal_count = count_o200k(literal.to_string());
            assert!(literal_count > 1, "expected multi-token count for {literal}");
            let wrapped = format!("Before {literal} after");
            assert!(count_o200k(wrapped) > literal_count);
        }
    }

    #[test]
    fn batch_equals_sum_of_individual_counts() {
        let samples = vec![
            "Hello, world!".to_string(),
            "中文和 English 混合测试，包含公式 $E = mc^2$。".to_string(),
            String::new(),
            "```rust\nfn main() { println!(\"ok\"); }\n```".to_string(),
        ];
        let expected: u32 = samples.iter().cloned().map(count_o200k).sum();
        assert_eq!(count_o200k_batch(samples), expected);
    }
}
