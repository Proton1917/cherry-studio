use crate::budget::{BudgetLedger, PromptLocale};
use crate::graph::ClaimGraph;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReasoningPolicyKind {
    BestOfN,
    #[default]
    FixedPeer,
    Adaptive,
}

impl ReasoningPolicyKind {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "best_of_n" | "best-of-n" | "bon" | "independent" => Some(Self::BestOfN),
            "fixed_peer" | "fixed-peer" | "fixed" | "peer" | "parallel" => Some(Self::FixedPeer),
            "adaptive" | "adaptive_graph" | "adaptive-graph" | "dynamic" | "graph" => {
                Some(Self::Adaptive)
            }
            _ => None,
        }
    }

    pub fn allows_communication(self) -> bool {
        !matches!(self, Self::BestOfN)
    }

    pub fn enables_claim_graph(self) -> bool {
        matches!(self, Self::Adaptive)
    }

    pub fn allows_dynamic_spawn(self) -> bool {
        matches!(self, Self::Adaptive)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DynamicSpawnRequest {
    pub claim_id: String,
    pub focus_prompt: String,
}

pub fn plan_dynamic_spawn(
    policy: ReasoningPolicyKind,
    graph: &ClaimGraph,
    ledger: &BudgetLedger,
    current_routes: usize,
    max_routes: usize,
    elapsed_ms: f64,
    locale: PromptLocale,
) -> Option<DynamicSpawnRequest> {
    if !policy.allows_dynamic_spawn()
        || current_routes >= max_routes
        || !ledger.has_headroom_for_spawn(elapsed_ms)
    {
        return None;
    }
    let target = graph.next_spawn_candidate(1)?;
    let focus_prompt = match locale {
        PromptLocale::Zh => format!(
            "【动态调度子任务 · 聚焦命题 {}】\n已有路线将下述关键命题标记为阻塞引理或存在争议：\n{}\n\n请你集中算力对该命题进行独立严格证明或构造具体反例（若可使用验证工具请优先验算）。得出结果后调用 `propose_claim` 或 `refute_claim` 更新全局命题图，随后调用 `submit_candidate` 提交结论。",
            target.id, target.statement
        ),
        PromptLocale::En => format!(
            "[Dynamic Subtask · Focus on Claim {}]\nPeer routes flagged the following key claim as blocking or contested:\n{}\n\nFocus your effort on rigorously proving this claim or constructing a concrete counterexample (prefer verification tools when available). Update the global claim graph via `propose_claim` or `refute_claim`, then call `submit_candidate`.",
            target.id, target.statement
        ),
    };
    Some(DynamicSpawnRequest {
        claim_id: target.id.clone(),
        focus_prompt,
    })
}
