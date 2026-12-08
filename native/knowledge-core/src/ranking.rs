use std::cmp::Ordering;
use std::collections::HashMap;

/// RRF constant (1-indexed rank), matching `KnowledgeIndexStore.ts`.
pub const RRF_K: f64 = 60.0;

#[derive(Debug, Clone, PartialEq)]
pub struct RrfEntry {
    pub unit_id: String,
    pub score: f64,
}

/// Pure Reciprocal Rank Fusion matching `KnowledgeIndexStore.ts#fuseWithRrf`:
/// - `vector` lane weighted by `alpha`, `bm25` lane weighted by `1 - alpha`
/// - Preserves first-seen insertion order on ties (stable descending sort)
/// - Returns top `top_k` entries
pub fn fuse_rrf_ids(
    vector_unit_ids: &[String],
    bm25_unit_ids: &[String],
    alpha: f64,
    top_k: usize,
) -> Vec<RrfEntry> {
    let mut entries: Vec<RrfEntry> = Vec::with_capacity(vector_unit_ids.len() + bm25_unit_ids.len());
    let mut index_by_id: HashMap<&str, usize> =
        HashMap::with_capacity(vector_unit_ids.len() + bm25_unit_ids.len());

    for (ids, weight) in [(vector_unit_ids, alpha), (bm25_unit_ids, 1.0 - alpha)] {
        for (idx, unit_id) in ids.iter().enumerate() {
            let contribution = weight / (RRF_K + (idx + 1) as f64);
            if let Some(&pos) = index_by_id.get(unit_id.as_str()) {
                entries[pos].score += contribution;
            } else {
                let pos = entries.len();
                index_by_id.insert(unit_id.as_str(), pos);
                entries.push(RrfEntry {
                    unit_id: unit_id.clone(),
                    score: contribution,
                });
            }
        }
    }

    entries.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal));
    entries.truncate(top_k);
    entries
}

#[derive(Debug, Clone, PartialEq)]
pub struct RerankScoreInput {
    pub original_index: usize,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MergedRerankItem {
    pub original_index: usize,
    pub score: f64,
    pub rank: usize,
}

/// Pure rerank result merging matching `rerank.ts#mergeRerankResults`:
/// - Last entry wins if `rerank_results` has duplicate `original_index` (matching JS `new Map(...)`)
/// - Iterates `0..result_count` in original order, keeping only indices present in the map
/// - Stable descending sort by `score`, then assigns 1-based `rank`
pub fn merge_rerank_order(
    result_count: usize,
    rerank_results: &[RerankScoreInput],
    default_score: f64,
) -> Vec<MergedRerankItem> {
    let mut score_map: HashMap<usize, f64> = HashMap::with_capacity(rerank_results.len());
    for item in rerank_results {
        score_map.insert(item.original_index, item.score.unwrap_or(default_score));
    }

    let mut merged: Vec<MergedRerankItem> = Vec::with_capacity(score_map.len().min(result_count));
    for idx in 0..result_count {
        if let Some(&score) = score_map.get(&idx) {
            merged.push(MergedRerankItem {
                original_index: idx,
                score,
                rank: 0,
            });
        }
    }

    merged.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal));
    for (idx, item) in merged.iter_mut().enumerate() {
        item.rank = idx + 1;
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rrf_fuses_and_deduplicates_with_stable_order() {
        let vec_ids = vec!["u1".into(), "u2".into(), "u3".into()];
        let bm25_ids = vec!["u2".into(), "u4".into(), "u1".into()];
        let out = fuse_rrf_ids(&vec_ids, &bm25_ids, 0.5, 3);
        assert_eq!(out.len(), 3);
        // u2 is rank 2 in vector + rank 1 in bm25 -> highest
        assert_eq!(out[0].unit_id, "u2");
        assert_eq!(out[1].unit_id, "u1");
        assert_eq!(out[2].unit_id, "u4");
    }

    #[test]
    fn rerank_merge_respects_map_overwrite_and_stable_ties() {
        let inputs = vec![
            RerankScoreInput {
                original_index: 2,
                score: Some(0.8),
            },
            RerankScoreInput {
                original_index: 0,
                score: Some(0.8),
            },
            RerankScoreInput {
                original_index: 1,
                score: None,
            },
            RerankScoreInput {
                original_index: 99,
                score: Some(1.0),
            },
        ];
        let out = merge_rerank_order(3, &inputs, 0.3);
        assert_eq!(out.len(), 3);
        // index 0 and 2 tie at 0.8; 0 appears earlier in 0..3 so stable sort keeps 0 before 2
        assert_eq!(out[0].original_index, 0);
        assert_eq!(out[0].rank, 1);
        assert_eq!(out[1].original_index, 2);
        assert_eq!(out[1].rank, 2);
        assert_eq!(out[2].original_index, 1);
        assert_eq!(out[2].score, 0.3);
        assert_eq!(out[2].rank, 3);
    }
}
