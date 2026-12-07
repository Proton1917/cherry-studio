mod budget;
mod graph;
mod policy;
mod scanner;
mod workspace;

use std::collections::{HashMap, VecDeque};

use napi_derive::napi;
use serde::Deserialize;

use crate::budget::{BudgetLedger, BudgetLimits, ProUsage, PromptLocale};
use crate::graph::{ClaimStatus, EvidenceTier};
use crate::policy::{ReasoningPolicyKind, plan_dynamic_spawn};
use crate::scanner::{InlineSignal, MAX_ROUTES, MessageKind, RouteId};
use crate::workspace::{
    BoardEntry, CandidateAnswer, PeerMessage, RoutePhase, ScratchpadEntry, SummaryWindow,
    ToolDedupSlot, Workspace, truncate_chars,
};

#[napi(object)]
#[derive(Clone, Debug, Default)]
pub struct CoordinatorConfig {
    pub user_question: String,
    pub communication_enabled: Option<bool>,
    pub communication_mode: Option<String>,
    pub max_steps_per_route: Option<u32>,
    pub first_summary_ms: Option<f64>,
    pub summary_interval_ms: Option<f64>,
    pub interaction_debounce_ms: Option<f64>,
    pub preempt_after_ms: Option<f64>,
    pub preempt_min_chars: Option<u32>,
    pub min_explore_ms: Option<f64>,
    pub max_explore_ms: Option<f64>,
    pub policy: Option<String>,
    pub initial_routes: Option<u32>,
    pub max_routes: Option<u32>,
    pub total_token_budget: Option<f64>,
    pub max_cost_usd: Option<f64>,
    pub independent_explore_ms: Option<f64>,
    pub locale: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CoordinatorAction {
    /// `'spawn_route' | 'start_step' | 'abort_step' | 'run_summary' | 'start_synthesis' | 'finish' | 'fail'`
    pub kind: String,
    pub route_id: Option<String>,
    pub step_index: Option<u32>,
    pub summary_seq: Option<u32>,
    pub prompt: Option<String>,
    pub reason: Option<String>,
    pub claim_id: Option<String>,
}

#[napi(object)]
#[derive(Default)]
pub struct SummaryPublication {
    pub markdown: Option<String>,
    pub unavailable_interaction_kind: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolResolution {
    /// `'immediate' | 'cached' | 'inflight' | 'execute'`
    pub kind: String,
    pub dedup_key: Option<String>,
    pub output: Option<String>,
    pub candidate_accepted: Option<bool>,
}

#[napi(object)]
pub struct PeerSendResult {
    pub output: String,
    pub actions: Vec<CoordinatorAction>,
}

#[derive(Deserialize)]
struct CheckPeersArgs {
    route: Option<String>,
}

#[derive(Deserialize)]
struct SubmitCandidateArgs {
    answer: Option<String>,
    evidence: Option<String>,
    confidence: Option<String>,
}

#[derive(Deserialize)]
struct QueryGraphArgs {
    filter: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CommunicationMode {
    Inline,
    Tools,
    Draft,
}

struct ResolvedConfig {
    user_question: String,
    locale: PromptLocale,
    policy: ReasoningPolicyKind,
    initial_routes: usize,
    max_routes: usize,
    communication_enabled: bool,
    communication_mode: CommunicationMode,
    max_steps_per_route: u32,
    first_summary_ms: f64,
    summary_interval_ms: f64,
    interaction_debounce_ms: f64,
    preempt_after_ms: f64,
    preempt_min_chars: usize,
    min_explore_ms: f64,
    max_explore_ms: f64,
    independent_explore_ms: f64,
    total_token_budget: Option<u64>,
    max_cost_usd: Option<f64>,
}

impl From<CoordinatorConfig> for ResolvedConfig {
    fn from(raw: CoordinatorConfig) -> Self {
        let communication_mode = match raw.communication_mode.as_deref() {
            Some("tools") => CommunicationMode::Tools,
            Some("draft") => CommunicationMode::Draft,
            _ => CommunicationMode::Inline,
        };
        let requested_comm = raw.communication_enabled.unwrap_or(true);
        let policy = raw
            .policy
            .as_deref()
            .and_then(ReasoningPolicyKind::parse)
            .unwrap_or_else(|| {
                if !requested_comm {
                    ReasoningPolicyKind::BestOfN
                } else if communication_mode == CommunicationMode::Draft {
                    ReasoningPolicyKind::FixedPeer
                } else {
                    ReasoningPolicyKind::Adaptive
                }
            });
        let initial_routes = (raw.initial_routes.unwrap_or(4) as usize).clamp(1, MAX_ROUTES);
        let max_routes = if policy.allows_dynamic_spawn() {
            (raw.max_routes.unwrap_or(6) as usize).clamp(initial_routes, MAX_ROUTES)
        } else {
            initial_routes
        };
        let locale = raw
            .locale
            .as_deref()
            .and_then(PromptLocale::parse)
            .unwrap_or_else(|| PromptLocale::detect(&raw.user_question));
        let communication_enabled =
            policy.allows_communication() && requested_comm && max_routes > 1;
        let total_token_budget = raw
            .total_token_budget
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v as u64);
        let max_cost_usd = raw.max_cost_usd.filter(|v| v.is_finite() && *v >= 0.0);

        Self {
            user_question: raw.user_question,
            locale,
            policy,
            initial_routes,
            max_routes,
            communication_enabled,
            communication_mode,
            max_steps_per_route: raw.max_steps_per_route.unwrap_or(6).max(1),
            first_summary_ms: raw.first_summary_ms.unwrap_or(6_000.0),
            summary_interval_ms: raw.summary_interval_ms.unwrap_or(14_000.0),
            interaction_debounce_ms: raw.interaction_debounce_ms.unwrap_or(2_500.0),
            preempt_after_ms: raw.preempt_after_ms.unwrap_or(12_000.0),
            preempt_min_chars: raw.preempt_min_chars.unwrap_or(2_400) as usize,
            min_explore_ms: raw.min_explore_ms.unwrap_or(10_000.0),
            max_explore_ms: raw.max_explore_ms.unwrap_or(240_000.0),
            independent_explore_ms: raw
                .independent_explore_ms
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.0),
            total_token_budget,
            max_cost_usd,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TurnStage {
    Exploring,
    AwaitingSynthesis,
    Synthesizing,
    Finished,
    Cancelled,
}

struct PendingInteraction {
    kind: MessageKind,
    body: String,
    observed_at_ms: f64,
}

struct ActiveSummary {
    seq: u32,
    interaction_kind: Option<MessageKind>,
}

struct DeferredPeerSend {
    sender: RouteId,
    targets: Vec<RouteId>,
    kind: MessageKind,
    body: String,
}

#[napi]
pub struct ProCoordinator {
    cfg: ResolvedConfig,
    ledger: BudgetLedger,
    ws: Workspace,
    stage: TurnStage,
    started_at_ms: Option<f64>,
    last_progress_summary_at_ms: Option<f64>,
    pending_interactions: VecDeque<PendingInteraction>,
    deferred_peer_sends: VecDeque<DeferredPeerSend>,
    active_summary: Option<ActiveSummary>,
    next_summary_seq: u32,
}

#[napi]
impl ProCoordinator {
    #[napi(constructor)]
    pub fn new(config: CoordinatorConfig) -> Self {
        let cfg = ResolvedConfig::from(config);
        let ledger = BudgetLedger::new(
            BudgetLimits {
                total_token_budget: cfg.total_token_budget,
                max_cost_usd: cfg.max_cost_usd,
                max_explore_ms: cfg.max_explore_ms,
            },
            cfg.initial_routes,
        );
        let ws = Workspace::new(cfg.initial_routes, cfg.max_steps_per_route);
        Self {
            cfg,
            ledger,
            ws,
            stage: TurnStage::Exploring,
            started_at_ms: None,
            last_progress_summary_at_ms: None,
            pending_interactions: VecDeque::new(),
            deferred_peer_sends: VecDeque::new(),
            active_summary: None,
            next_summary_seq: 1,
        }
    }

    #[napi]
    pub fn claim_graph_enabled(&self) -> bool {
        self.cfg.policy.enables_claim_graph()
            && self.cfg.communication_mode != CommunicationMode::Draft
    }

    #[napi]
    pub fn communication_enabled(&self) -> bool {
        self.cfg.communication_enabled
    }

    #[napi]
    pub fn locale(&self) -> String {
        match self.cfg.locale {
            PromptLocale::Zh => "zh".to_owned(),
            PromptLocale::En => "en".to_owned(),
        }
    }

    #[napi]
    pub fn active_route_labels(&self) -> Vec<String> {
        (0..self.ws.route_count())
            .map(|i| RouteId(i).as_str().to_owned())
            .collect()
    }

    #[napi]
    pub fn is_active_step(&self, route_id: String, step_index: u32) -> bool {
        let Some(idx) = RouteId::parse(&route_id, self.ws.route_count()) else {
            return false;
        };
        self.ws
            .routes
            .get(idx.0)
            .is_some_and(|r| r.phase == RoutePhase::RunningStep && r.step_index == step_index)
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn record_usage(
        &mut self,
        model: String,
        input_tokens: f64,
        output_tokens: f64,
        reasoning_tokens: f64,
        cache_read_tokens: f64,
        cache_write_tokens: f64,
        now_ms: f64,
    ) -> Vec<CoordinatorAction> {
        let delta = ProUsage {
            input_tokens: input_tokens.max(0.0) as u64,
            output_tokens: output_tokens.max(0.0) as u64,
            reasoning_tokens: reasoning_tokens.max(0.0) as u64,
            cache_read_input_tokens: cache_read_tokens.max(0.0) as u64,
            cache_creation_input_tokens: cache_write_tokens.max(0.0) as u64,
        };
        self.ledger.record_usage(&model, delta);
        if self.stage == TurnStage::Exploring {
            self.poll_next_actions(now_ms)
        } else {
            Vec::new()
        }
    }

    /// Byte-identical across all initial routes so Step 0 shares the provider prefix cache.
    #[napi]
    pub fn shared_system_prompt(&self) -> String {
        let total = self.ws.route_count();
        let locale = self.cfg.locale;
        let mode = self.cfg.communication_mode;
        if self.cfg.max_routes == 1 {
            return match (locale, mode) {
                (PromptLocale::Zh, CommunicationMode::Draft) => {
                    "请针对当前问题进行多步深度推导与反例自检，在确认边界无误后写出完整候选结论与关键依据。".to_owned()
                }
                (PromptLocale::Zh, _) => {
                    "请针对当前问题进行深入推导与边界反例核查，确认结论后调用 `submit_candidate` 提交候选结论与关键依据。".to_owned()
                }
                (PromptLocale::En, CommunicationMode::Draft) => {
                    "Work through this problem with thorough multi-step reasoning and counterexample self-checks. Once boundary cases are verified, write out your complete candidate conclusion and key supporting evidence.".to_owned()
                }
                (PromptLocale::En, _) => {
                    "Work through this problem with thorough reasoning and boundary/counterexample checks. Once confident in your conclusion, call `submit_candidate` with your candidate answer and key supporting evidence.".to_owned()
                }
            };
        }

        let labels: Vec<&str> = (0..total).map(|i| RouteId(i).as_str()).collect();
        let roster = match locale {
            PromptLocale::Zh => labels.join("、"),
            PromptLocale::En => labels.join(", "),
        };
        let target_choices = format!("{}|all", labels.join("|"));

        let base = match (locale, mode, self.cfg.communication_enabled) {
            (PromptLocale::Zh, CommunicationMode::Inline, false) => format!(
                "共 {total} 条独立推理路线正并行求解同一问题。请深入推导并在确认结论后调用 `submit_candidate` 提交最终候选答案与关键依据。"
            ),
            (PromptLocale::En, CommunicationMode::Inline, false) => format!(
                "{total} independent reasoning routes are solving this problem in parallel. Derive carefully and call `submit_candidate` with your final candidate answer and key evidence once verified."
            ),
            (PromptLocale::Zh, CommunicationMode::Inline, true) => [
                format!("共 {total} 条同侪推理路线（{roster}）正并行探索当前问题。各路自由选择切入角度，无需预设分工。"),
                format!("1. 边想边发（零等待内联标签）：在思考过程中可随时写出 `<status>当前研究方向与已验条件</status>` 更新公共近况栏；发现反例、关键引理或需向同伴核实时，直接写出 `<send to=\"{target_choices}\" kind=\"counterexample|question|evidence\">具体内容与算式</send>`，写完无需停顿，继续往下推导。"),
                "2. 查看近况与收信：需要了解同伴研究方向、读取收件箱或查看共享工具验算记录时，调用 `check_peers` 工具。".to_owned(),
                "3. 提交候选结论：完成推导与必要的边界核查后，调用 `submit_candidate` 提交本路候选答案、核心依据与置信度。".to_owned(),
            ]
            .join("\n"),
            (PromptLocale::En, CommunicationMode::Inline, true) => [
                format!("{total} peer reasoning routes ({roster}) are exploring this problem in parallel. Choose your own angle freely without preset roles."),
                format!("1. Inline status & messaging (non-blocking): while thinking, emit `<status>current approach and verified conditions</status>` to update the shared board, or `<send to=\"{target_choices}\" kind=\"counterexample|question|evidence\">concrete details and calculations</send>` whenever you find a counterexample, key lemma, or question to verify—continue reasoning immediately without pausing."),
                "2. Check peers & inbox: call `check_peers` whenever you want to inspect peer statuses, read unread inbox messages, or view shared verification tool results.".to_owned(),
                "3. Submit candidate: once your derivation and edge-case checks are complete, call `submit_candidate` with your candidate answer, key evidence, and confidence.".to_owned(),
            ]
            .join("\n"),
            (PromptLocale::Zh, _, false) => [
                format!("共 {total} 条独立推理路线正并行求解同一问题。各路自由选择切入角度。"),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
            (PromptLocale::En, _, false) => [
                format!("{total} independent reasoning routes are solving this problem in parallel. Choose your own angle freely."),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
            (PromptLocale::Zh, CommunicationMode::Tools, true) => [
                format!("共 {total} 条推理路线（{roster}）正并行探索当前问题。各路自由选择切入角度。"),
                "调用 `update_peer_status` 更新当前方向与已验条件。发现反例、关键引理或需核实的问题时，调用 `send_peer_message` 将具体内容发给指定路线或 `all`，然后继续推导。调用 `check_peers` 查看近况、消息和共享验算结果。".to_owned(),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
            (PromptLocale::En, CommunicationMode::Tools, true) => [
                format!("{total} reasoning routes ({roster}) are exploring this problem in parallel. Choose your own angle freely."),
                "Call `update_peer_status` to post your current approach and verified conditions. When you find a counterexample, key lemma, or question to verify, call `send_peer_message` targeting specific routes or `all`, then continue reasoning. Call `check_peers` to inspect peer statuses, inbox messages, and shared verification results.".to_owned(),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
            (PromptLocale::Zh, CommunicationMode::Draft, true) => [
                format!("共 {total} 条推理路线（{roster}）正并行探索当前问题。各路自由选择切入角度。"),
                format!("你的输出是供协作的草稿。在草稿中写出 `<status>当前研究方向与已验条件</status>` 更新近况，写出 `<send to=\"{target_choices}\" kind=\"counterexample|question|evidence\">具体内容与算式</send>` 发送核查消息。竖线分隔可选值。等待回复时，发出标签后结束本次草稿。后续草稿会收到新消息和近况。"),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
            (PromptLocale::En, CommunicationMode::Draft, true) => [
                format!("{total} reasoning routes ({roster}) are exploring this problem in parallel. Choose your own angle freely."),
                format!("Your output is a collaborative working draft. Emit `<status>current approach and verified conditions</status>` to update the shared board, and `<send to=\"{target_choices}\" kind=\"counterexample|question|evidence\">concrete details and calculations</send>` to send verification messages (pipe separates allowed values). If waiting for a reply, emit your tag and end this draft; subsequent steps will deliver new peer messages and statuses."),
                self.candidate_instruction().to_owned(),
            ]
            .join("\n"),
        };

        if self.claim_graph_enabled() {
            let graph_note = match locale {
                PromptLocale::Zh => {
                    "\n全局命题图协作：仅在得出关键引理、阻塞子问题或确定反例时调用 `propose_claim`（遇到卡点引理可标 `blocking: true` 供调度器动态增派算力）、`refute_claim`（推翻命题并自动级联标脏下游结论）或 `query_graph`。勿为琐碎步骤过度调用。"
                }
                PromptLocale::En => {
                    "\nGlobal Claim Graph: use `propose_claim` (set `blocking: true` on hard blocking lemmas so the scheduler may allocate extra routes), `refute_claim` (refutes a claim and invalidates dependent downstream claims), or `query_graph` only for key lemmas, verified counterexamples, or blocking bottlenecks."
                }
            };
            format!("{base}{graph_note}")
        } else {
            base
        }
    }

    #[napi]
    pub fn update_peer_status(
        &mut self,
        route_id: String,
        step_index: u32,
        text: String,
    ) -> String {
        if let Some(sender) = self.tool_communication_route(&route_id, step_index) {
            self.record_status(sender, text);
            match self.cfg.locale {
                PromptLocale::Zh => "已更新近况。".to_owned(),
                PromptLocale::En => "Status updated.".to_owned(),
            }
        } else {
            match self.cfg.locale {
                PromptLocale::Zh => "当前路线已结束近况更新。".to_owned(),
                PromptLocale::En => "This route is no longer accepting status updates.".to_owned(),
            }
        }
    }

    #[napi]
    pub fn send_peer_message(
        &mut self,
        route_id: String,
        step_index: u32,
        to: String,
        kind: String,
        body: String,
        now_ms: f64,
    ) -> PeerSendResult {
        let total = self.ws.route_count();
        let locale = self.cfg.locale;
        let mut actions = Vec::new();
        let output = if let Some(sender) = self.tool_communication_route(&route_id, step_index) {
            let targets = RouteId::parse_targets(&to, sender, total);
            let body = body.trim().to_owned();
            if targets.is_empty() || body.is_empty() {
                match locale {
                    PromptLocale::Zh => "请提供其他路线的标识及消息内容。",
                    PromptLocale::En => {
                        "Please provide valid target route label(s) and a non-empty message body."
                    }
                }
            } else {
                let kind = MessageKind::parse(Some(&kind), &body);
                self.record_peer_send(sender, &targets, kind, body, now_ms, &mut actions);
                actions.extend(self.poll_next_actions(now_ms));
                match locale {
                    PromptLocale::Zh => "已登记消息，请继续推导。",
                    PromptLocale::En => "Message queued; continue your derivation.",
                }
            }
        } else {
            match locale {
                PromptLocale::Zh => "当前路线已结束消息发送。",
                PromptLocale::En => "This route is no longer accepting peer messages.",
            }
        };
        PeerSendResult {
            output: output.to_owned(),
            actions,
        }
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn propose_claim(
        &mut self,
        route_id: String,
        step_index: u32,
        statement: String,
        depends_on: Option<Vec<String>>,
        blocking: Option<bool>,
        evidence: Option<String>,
        verifier_ref: Option<String>,
        now_ms: f64,
    ) -> PeerSendResult {
        let locale = self.cfg.locale;
        let Some(sender) = RouteId::parse(&route_id, self.ws.route_count()) else {
            return PeerSendResult {
                output: "Unknown route".to_owned(),
                actions: Vec::new(),
            };
        };
        if self.stage != TurnStage::Exploring
            || self.ws.routes[sender.0].phase != RoutePhase::RunningStep
            || self.ws.routes[sender.0].step_index != step_index
        {
            return PeerSendResult {
                output: match locale {
                    PromptLocale::Zh => "当前路线已结束命题登记。".to_owned(),
                    PromptLocale::En => {
                        "This route is no longer accepting claim proposals.".to_owned()
                    }
                },
                actions: Vec::new(),
            };
        }
        if statement.trim().is_empty() {
            return PeerSendResult {
                output: match locale {
                    PromptLocale::Zh => "命题内容不能为空。".to_owned(),
                    PromptLocale::En => "Claim statement must not be empty.".to_owned(),
                },
                actions: Vec::new(),
            };
        }

        let resolved_tier = verifier_ref
            .as_deref()
            .and_then(|vref| self.lookup_verifier_tier(vref));
        let valid_verifier_ref = if resolved_tier.is_some() {
            verifier_ref
        } else {
            None
        };
        let evidence_tier = resolved_tier.unwrap_or(EvidenceTier::ModelSelf);

        let outcome = self.ws.claim_graph.propose_claim(
            sender,
            &statement,
            depends_on.unwrap_or_default(),
            blocking.unwrap_or(false),
            evidence,
            evidence_tier,
            valid_verifier_ref,
        );

        if let Some(existing) = self.ws.claim_graph.get(&outcome.claim_id)
            && matches!(existing.status, ClaimStatus::Refuted)
        {
            let refute_detail = existing
                .refutations
                .last()
                .map(|r| r.summary.as_str())
                .unwrap_or_default();
            let output = match locale {
                PromptLocale::Zh => format!(
                    "注意：命题 {} 此前已被证伪（{}），请勿继续依赖该结论。",
                    outcome.claim_id, refute_detail
                ),
                PromptLocale::En => format!(
                    "Warning: claim {} has already been refuted ({}); do not rely on it.",
                    outcome.claim_id, refute_detail
                ),
            };
            let actions = self.poll_next_actions(now_ms);
            return PeerSendResult { output, actions };
        }

        let milestone = match locale {
            PromptLocale::Zh => format!(
                "登记命题 {}：{}",
                outcome.claim_id,
                truncate_chars(statement.trim(), 160)
            ),
            PromptLocale::En => format!(
                "Proposed claim {}: {}",
                outcome.claim_id,
                truncate_chars(statement.trim(), 160)
            ),
        };
        self.ws.summary_window.milestones.push(milestone);

        let mut actions = Vec::new();
        let started_at = *self.started_at_ms.get_or_insert(now_ms);
        if outcome.is_blocking {
            self.try_schedule_dynamic_spawns(now_ms, started_at, &mut actions);
        }
        actions.extend(self.poll_next_actions(now_ms));

        let output = match (locale, outcome.deduplicated, outcome.is_blocking) {
            (PromptLocale::Zh, true, _) => {
                format!("已合并至相近命题 {} 并附加证据。", outcome.claim_id)
            }
            (PromptLocale::Zh, false, true) => format!(
                "已登记阻塞命题 {}，调度器已评估是否增派定向路线。",
                outcome.claim_id
            ),
            (PromptLocale::Zh, false, false) => format!("已登记命题 {}。", outcome.claim_id),
            (PromptLocale::En, true, _) => format!(
                "Merged into existing claim {} and attached evidence.",
                outcome.claim_id
            ),
            (PromptLocale::En, false, true) => format!(
                "Registered blocking claim {}; scheduler evaluated dynamic route allocation.",
                outcome.claim_id
            ),
            (PromptLocale::En, false, false) => format!("Registered claim {}.", outcome.claim_id),
        };
        PeerSendResult { output, actions }
    }

    #[napi]
    pub fn refute_claim(
        &mut self,
        route_id: String,
        step_index: u32,
        claim_id: String,
        counterexample: String,
        verifier_ref: Option<String>,
        now_ms: f64,
    ) -> PeerSendResult {
        let locale = self.cfg.locale;
        let Some(sender) = RouteId::parse(&route_id, self.ws.route_count()) else {
            return PeerSendResult {
                output: "Unknown route".to_owned(),
                actions: Vec::new(),
            };
        };
        if self.stage != TurnStage::Exploring
            || self.ws.routes[sender.0].phase != RoutePhase::RunningStep
            || self.ws.routes[sender.0].step_index != step_index
        {
            return PeerSendResult {
                output: match locale {
                    PromptLocale::Zh => "当前路线已结束命题证伪。".to_owned(),
                    PromptLocale::En => {
                        "This route is no longer accepting claim refutations.".to_owned()
                    }
                },
                actions: Vec::new(),
            };
        }
        if counterexample.trim().is_empty() {
            return PeerSendResult {
                output: match locale {
                    PromptLocale::Zh => "请提供具体的反例或矛盾依据。".to_owned(),
                    PromptLocale::En => {
                        "Please provide a concrete counterexample or contradiction.".to_owned()
                    }
                },
                actions: Vec::new(),
            };
        }

        let resolved_tier = verifier_ref
            .as_deref()
            .and_then(|vref| self.lookup_verifier_tier(vref));
        let valid_verifier_ref = if resolved_tier.is_some() {
            verifier_ref
        } else {
            None
        };
        let tier = resolved_tier.unwrap_or(EvidenceTier::PeerReview);

        let Some(outcome) = self.ws.claim_graph.refute_claim(
            &claim_id,
            sender,
            &counterexample,
            tier,
            valid_verifier_ref,
        ) else {
            return PeerSendResult {
                output: match locale {
                    PromptLocale::Zh => format!("未找到命题 {claim_id}。"),
                    PromptLocale::En => format!("Claim {claim_id} not found."),
                },
                actions: Vec::new(),
            };
        };

        let mut actions = Vec::new();
        let stale_clause = if outcome.invalidated_claims.is_empty() {
            String::new()
        } else {
            match locale {
                PromptLocale::Zh => format!(
                    "；依赖它的下游命题 [{}] 已自动标脏",
                    outcome.invalidated_claims.join(", ")
                ),
                PromptLocale::En => format!(
                    "; dependent downstream claims [{}] marked stale",
                    outcome.invalidated_claims.join(", ")
                ),
            }
        };

        let notice_body = match locale {
            PromptLocale::Zh => format!(
                "命题 {} 已被证伪（{}）：{}{}",
                outcome.claim_id,
                tier.label(locale),
                truncate_chars(counterexample.trim(), 240),
                stale_clause
            ),
            PromptLocale::En => format!(
                "Claim {} was refuted ({}): {}{}",
                outcome.claim_id,
                tier.label(locale),
                truncate_chars(counterexample.trim(), 240),
                stale_clause
            ),
        };

        if self.cfg.communication_enabled && !outcome.affected_routes.is_empty() {
            self.record_peer_send(
                sender,
                &outcome.affected_routes,
                MessageKind::Counterexample,
                notice_body,
                now_ms,
                &mut actions,
            );
        } else {
            self.ws.interaction_log.push(format!(
                "{} refuted {}: {}",
                sender.as_str(),
                outcome.claim_id,
                truncate_chars(counterexample.trim(), 240)
            ));
            self.pending_interactions.push_back(PendingInteraction {
                kind: MessageKind::Counterexample,
                body: notice_body,
                observed_at_ms: now_ms,
            });
        }

        let started_at = *self.started_at_ms.get_or_insert(now_ms);
        self.try_schedule_dynamic_spawns(now_ms, started_at, &mut actions);
        actions.extend(self.poll_next_actions(now_ms));

        let output = match locale {
            PromptLocale::Zh => {
                format!(
                    "已更新命题 {} 为证伪状态{}。",
                    outcome.claim_id, stale_clause
                )
            }
            PromptLocale::En => {
                format!(
                    "Recorded refutation for claim {}{}.",
                    outcome.claim_id, stale_clause
                )
            }
        };
        PeerSendResult { output, actions }
    }

    #[napi]
    pub fn cancel(&mut self) {
        self.stage = TurnStage::Cancelled;
        for route in &mut self.ws.routes {
            route.inbox.clear();
            route.current_step_reasoning.clear();
            route.current_step_reasoning_chars = 0;
            route.pending_continuation_note = None;
        }
        self.ws.summary_window.clear();
        self.pending_interactions.clear();
        self.deferred_peer_sends.clear();
        self.active_summary = None;
    }

    #[napi]
    pub fn is_cancelled(&self) -> bool {
        self.stage == TurnStage::Cancelled
    }

    #[napi]
    pub fn poll_next_actions(&mut self, now_ms: f64) -> Vec<CoordinatorAction> {
        if matches!(self.stage, TurnStage::Finished | TurnStage::Cancelled) {
            return Vec::new();
        }
        let started_at = *self.started_at_ms.get_or_insert(now_ms);
        let mut actions = Vec::new();

        if self.stage == TurnStage::Exploring {
            let elapsed = now_ms - started_at;
            if let Some(reason) = self.ledger.exhaustion_reason(elapsed) {
                self.abort_running_routes(&mut actions, reason);
                self.stage = TurnStage::AwaitingSynthesis;
            } else {
                self.flush_deferred_peer_sends_if_ready(now_ms, started_at, &mut actions);
                self.try_schedule_dynamic_spawns(now_ms, started_at, &mut actions);
                self.launch_ready_routes(now_ms, &mut actions);
                self.break_mutual_wait_if_needed(now_ms, &mut actions);
                if self.should_stop_exploring(now_ms, started_at) {
                    self.abort_running_routes(&mut actions, "converged");
                    self.stage = TurnStage::AwaitingSynthesis;
                }
            }
        }

        if matches!(
            self.stage,
            TurnStage::Exploring | TurnStage::AwaitingSynthesis
        ) && let Some(action) = self.next_summary_action(now_ms, started_at)
        {
            actions.push(action);
            return actions;
        }

        if self.stage == TurnStage::AwaitingSynthesis
            && self.active_summary.is_none()
            && !self.has_running_routes()
        {
            if self.all_routes_failed_without_progress() {
                self.stage = TurnStage::Finished;
                let message = self
                    .ws
                    .routes
                    .iter()
                    .find_map(|r| r.last_error.clone())
                    .unwrap_or_else(|| "All Pro exploration routes failed".to_owned());
                actions.push(CoordinatorAction {
                    kind: "fail".to_owned(),
                    route_id: None,
                    step_index: None,
                    summary_seq: None,
                    prompt: None,
                    reason: Some(message),
                    claim_id: None,
                });
            } else {
                self.stage = TurnStage::Synthesizing;
                actions.push(CoordinatorAction {
                    kind: "start_synthesis".to_owned(),
                    route_id: None,
                    step_index: None,
                    summary_seq: None,
                    prompt: Some(self.build_synthesis_prompt()),
                    reason: None,
                    claim_id: None,
                });
            }
        }

        actions
    }

    #[napi]
    pub fn push_reasoning_batch(
        &mut self,
        route_id: String,
        step_index: u32,
        delta: String,
        now_ms: f64,
    ) -> Vec<CoordinatorAction> {
        if self.stage != TurnStage::Exploring || delta.is_empty() {
            return Vec::new();
        }
        let total = self.ws.route_count();
        let Some(sender) = RouteId::parse(&route_id, total) else {
            return Vec::new();
        };
        let route_slot = &mut self.ws.routes[sender.0];
        if route_slot.phase != RoutePhase::RunningStep || route_slot.step_index != step_index {
            return Vec::new();
        }

        let delta_chars = delta.chars().count();
        route_slot.total_reasoning_chars += delta_chars;
        let signals = if self.cfg.communication_enabled {
            let scanned = route_slot.scanner.push(sender, total, &delta);
            self.ws
                .summary_window
                .record_reasoning(sender, &scanned.prose);
            let draft = if self.cfg.communication_mode == CommunicationMode::Draft {
                route_slot.current_step_reasoning_chars += scanned.prose.chars().count();
                &scanned.prose
            } else {
                route_slot.current_step_reasoning_chars += delta_chars;
                &delta
            };
            route_slot.current_step_reasoning.push_str(draft);
            if self.cfg.communication_mode == CommunicationMode::Tools {
                Vec::new()
            } else {
                scanned.signals
            }
        } else {
            route_slot.current_step_reasoning.push_str(&delta);
            route_slot.current_step_reasoning_chars += delta_chars;
            self.ws.summary_window.record_reasoning(sender, &delta);
            Vec::new()
        };

        let mut actions = Vec::new();
        for sig in signals {
            match sig {
                InlineSignal::Status { text } => self.record_status(sender, text),
                InlineSignal::Send {
                    targets,
                    kind,
                    body,
                } => {
                    self.record_peer_send(sender, &targets, kind, body, now_ms, &mut actions);
                }
            }
        }

        actions.extend(self.poll_next_actions(now_ms));
        actions
    }

    #[napi]
    pub fn resolve_tool_call(
        &mut self,
        route_id: String,
        step_index: u32,
        tool_name: String,
        canonical_args: String,
    ) -> ToolResolution {
        let total = self.ws.route_count();
        let locale = self.cfg.locale;
        let Some(route_idx) = RouteId::parse(&route_id, total) else {
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some("Unknown route".to_owned()),
                candidate_accepted: Some(false),
            };
        };

        if tool_name == "query_graph" {
            let filter = serde_json::from_str::<QueryGraphArgs>(&canonical_args)
                .ok()
                .and_then(|a| a.filter);
            let summary = self
                .ws
                .claim_graph
                .format_summary(locale, filter.as_deref());
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some(summary),
                candidate_accepted: Some(false),
            };
        }

        if tool_name == "check_peers" {
            let filter = serde_json::from_str::<CheckPeersArgs>(&canonical_args)
                .ok()
                .and_then(|a| a.route)
                .and_then(|r| RouteId::parse(&r, total));
            let board_text = self.ws.format_board(route_idx, filter, locale);
            let inbox_text = self.ws.routes[route_idx.0]
                .drain_inbox_formatted(locale)
                .unwrap_or_else(|| match locale {
                    PromptLocale::Zh => "收件箱暂无未读消息。".to_owned(),
                    PromptLocale::En => "No unread messages in your inbox.".to_owned(),
                });
            let label = route_idx.as_str();
            let out = match locale {
                PromptLocale::Zh => {
                    format!(
                        "你的路线标识为 {label}。\n当前各路近况：\n{board_text}\n\n{inbox_text}"
                    )
                }
                PromptLocale::En => format!(
                    "Your route label is {label}.\nCurrent peer status board:\n{board_text}\n\n{inbox_text}"
                ),
            };
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some(out),
                candidate_accepted: Some(false),
            };
        }

        if tool_name == "submit_candidate" {
            let parsed = serde_json::from_str::<SubmitCandidateArgs>(&canonical_args).unwrap_or(
                SubmitCandidateArgs {
                    answer: None,
                    evidence: None,
                    confidence: None,
                },
            );
            let route_state = &mut self.ws.routes[route_idx.0];
            if route_state.step_index == step_index
                && !route_state.inbox.is_empty()
                && route_state.can_continue()
            {
                let unread = route_state
                    .drain_inbox_formatted(locale)
                    .unwrap_or_default();
                let msg = match locale {
                    PromptLocale::Zh => format!(
                        "暂缓结案：在提交前收到同伴发来的新消息，请先核查是否影响结论，确认后再调用 submit_candidate：\n{unread}"
                    ),
                    PromptLocale::En => format!(
                        "Submission deferred: new peer message(s) arrived before submission. Please review whether they affect your conclusion, then call submit_candidate again:\n{unread}"
                    ),
                };
                return ToolResolution {
                    kind: "immediate".to_owned(),
                    dedup_key: None,
                    output: Some(msg),
                    candidate_accepted: Some(false),
                };
            }

            let answer = parsed.answer.unwrap_or_default().trim().to_owned();
            let evidence = parsed.evidence.unwrap_or_default().trim().to_owned();
            let confidence = parsed
                .confidence
                .unwrap_or_else(|| "medium".to_owned())
                .trim()
                .to_owned();
            if !answer.is_empty() {
                let board_text = match locale {
                    PromptLocale::Zh => format!("已提交候选解：{}", truncate_chars(&answer, 180)),
                    PromptLocale::En => {
                        format!("Candidate submitted: {}", truncate_chars(&answer, 180))
                    }
                };
                self.ws.board[route_idx.0] = Some(BoardEntry { text: board_text });
                self.ws.routes[route_idx.0].candidate = Some(CandidateAnswer {
                    answer,
                    evidence,
                    confidence,
                });
            }
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some(match locale {
                    PromptLocale::Zh => "候选结论已登记。".to_owned(),
                    PromptLocale::En => "Candidate conclusion recorded.".to_owned(),
                }),
                candidate_accepted: Some(true),
            };
        }

        if !is_deduplicable_tool(&tool_name) {
            self.ws.routes[route_idx.0].active_external_tools += 1;
            return ToolResolution {
                kind: "execute".to_owned(),
                dedup_key: None,
                output: None,
                candidate_accepted: None,
            };
        }

        let dedup_key = format!("{tool_name}::{canonical_args}");
        match self.ws.tool_dedup.get(&dedup_key) {
            Some(ToolDedupSlot::Completed { short_id, output }) => {
                let mut combined = match locale {
                    PromptLocale::Zh => format!("[共享复用 {short_id}]\n{output}"),
                    PromptLocale::En => format!("[shared cache {short_id}]\n{output}"),
                };
                if let Some(unread) = self.ws.routes[route_idx.0].drain_inbox_formatted(locale) {
                    combined.push_str("\n\n");
                    combined.push_str(&unread);
                }
                ToolResolution {
                    kind: "cached".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: Some(combined),
                    candidate_accepted: None,
                }
            }
            Some(ToolDedupSlot::Inflight) => {
                self.ws.routes[route_idx.0].active_external_tools += 1;
                ToolResolution {
                    kind: "inflight".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: None,
                    candidate_accepted: None,
                }
            }
            None => {
                self.ws.routes[route_idx.0].active_external_tools += 1;
                self.ws
                    .tool_dedup
                    .insert(dedup_key.clone(), ToolDedupSlot::Inflight);
                ToolResolution {
                    kind: "execute".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: None,
                    candidate_accepted: None,
                }
            }
        }
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn complete_external_tool(
        &mut self,
        route_id: String,
        dedup_key: String,
        tool_name: String,
        args_preview: String,
        raw_output: String,
        is_error: bool,
        now_ms: f64,
    ) -> String {
        let route_idx = RouteId::parse(&route_id, self.ws.route_count()).unwrap_or(RouteId(0));
        if let Some(route_state) = self.ws.routes.get_mut(route_idx.0) {
            route_state.active_external_tools = route_state.active_external_tools.saturating_sub(1);
        }

        if is_error {
            if !dedup_key.is_empty()
                && matches!(
                    self.ws.tool_dedup.get(&dedup_key),
                    Some(ToolDedupSlot::Inflight)
                )
            {
                self.ws.tool_dedup.remove(&dedup_key);
            }
            return raw_output;
        }

        if !dedup_key.is_empty()
            && let Some(ToolDedupSlot::Completed { short_id, output }) =
                self.ws.tool_dedup.get(&dedup_key)
        {
            return format!("[{short_id}]\n{output}");
        }

        let short_id = if tool_name.contains("python") {
            self.ws.python_seq += 1;
            format!("py#{}", self.ws.python_seq)
        } else {
            self.ws.tool_seq += 1;
            format!("tool#{}", self.ws.tool_seq)
        };

        if !dedup_key.is_empty() {
            if is_deduplicable_tool(&tool_name) {
                self.ws.tool_dedup.insert(
                    dedup_key,
                    ToolDedupSlot::Completed {
                        short_id: short_id.clone(),
                        output: raw_output.clone(),
                    },
                );
            } else {
                self.ws.tool_dedup.remove(&dedup_key);
            }
        }

        self.ws.scratchpad.push(ScratchpadEntry {
            short_id: short_id.clone(),
            route: route_idx,
            tool_name: tool_name.clone(),
            args_preview: truncate_chars(&args_preview, 100),
            output: raw_output.clone(),
            evidence_tier: EvidenceTier::from_tool_name(&tool_name),
        });
        self.ws.summary_window.tool_events.push(format!(
            "[{} · {}] {}",
            short_id,
            tool_name,
            truncate_chars(&raw_output, 240)
        ));
        self.ws
            .summary_window
            .first_tool_at_ms
            .get_or_insert(now_ms);

        format!("[{short_id}]\n{raw_output}")
    }

    #[napi]
    pub fn release_inflight_tool(
        &mut self,
        route_id: String,
        dedup_key: Option<String>,
        clear_slot: bool,
    ) {
        if let Some(route_idx) = RouteId::parse(&route_id, self.ws.route_count())
            && let Some(route_state) = self.ws.routes.get_mut(route_idx.0)
        {
            route_state.active_external_tools = route_state.active_external_tools.saturating_sub(1);
        }
        if clear_slot
            && let Some(key) = dedup_key
            && matches!(self.ws.tool_dedup.get(&key), Some(ToolDedupSlot::Inflight))
        {
            self.ws.tool_dedup.remove(&key);
        }
    }

    #[napi]
    pub fn drain_route_inbox_appendix(&mut self, route_id: String) -> String {
        let Some(route_idx) = RouteId::parse(&route_id, self.ws.route_count()) else {
            return String::new();
        };
        self.ws.routes[route_idx.0]
            .drain_inbox_formatted(self.cfg.locale)
            .unwrap_or_default()
    }

    #[napi]
    pub fn complete_route_step(
        &mut self,
        route_id: String,
        step_index: u32,
        final_text: String,
        now_ms: f64,
    ) -> Vec<CoordinatorAction> {
        if self.stage != TurnStage::Exploring {
            return Vec::new();
        }
        let Some(idx) = RouteId::parse(&route_id, self.ws.route_count()) else {
            return Vec::new();
        };
        if self.ws.routes[idx.0].phase != RoutePhase::RunningStep
            || self.ws.routes[idx.0].step_index != step_index
        {
            return Vec::new();
        }

        let tail_prose = self.ws.routes[idx.0].scanner.finish_step();
        if !tail_prose.is_empty() {
            self.ws.summary_window.record_reasoning(idx, &tail_prose);
            if self.cfg.communication_mode == CommunicationMode::Draft {
                self.ws.routes[idx.0]
                    .current_step_reasoning
                    .push_str(&tail_prose);
            }
        }
        let reasoning = std::mem::take(&mut self.ws.routes[idx.0].current_step_reasoning);
        self.ws.routes[idx.0].current_step_reasoning_chars = 0;
        let trimmed_text = if self.cfg.communication_mode == CommunicationMode::Draft {
            reasoning.trim().to_owned()
        } else {
            final_text.trim().to_owned()
        };
        let reasoning_tail = truncate_chars(&reasoning, 600);
        if !trimmed_text.is_empty() || !reasoning_tail.is_empty() {
            let digest = if !trimmed_text.is_empty() {
                truncate_chars(&trimmed_text, 700)
            } else {
                reasoning_tail
            };
            self.ws.routes[idx.0]
                .step_digests
                .push(format!("Step {step_index}: {digest}"));
        }
        self.ws.routes[idx.0].active_external_tools = 0;

        let has_candidate = self.ws.routes[idx.0].candidate.is_some();
        let can_continue = self.ws.routes[idx.0].can_continue();
        let has_unread = !self.ws.routes[idx.0].inbox.is_empty();
        if !can_continue {
            self.ws.routes[idx.0].inbox.clear();
        }

        let locale = self.cfg.locale;
        let label = idx.as_str();
        let candidate_instruction = self.candidate_instruction();
        if has_unread && can_continue {
            let unread = self.ws.routes[idx.0]
                .drain_inbox_formatted(locale)
                .unwrap_or_default();
            let board = self.ws.format_board(idx, None, locale);
            self.ws.routes[idx.0].step_index += 1;
            self.ws.routes[idx.0].pending_continuation_note = Some(match locale {
                PromptLocale::Zh => format!(
                    "你的路线标识为 {label}。\n{unread}\n\n当前各路近况：\n{board}\n请结合上述信息继续核查推导。{candidate_instruction}"
                ),
                PromptLocale::En => format!(
                    "Your route label is {label}.\n{unread}\n\nCurrent peer status board:\n{board}\nPlease review the information above and continue verifying your derivation. {candidate_instruction}"
                ),
            });
            self.ws.routes[idx.0].phase = RoutePhase::ReadyToContinue;
        } else if has_candidate && self.cfg.communication_mode != CommunicationMode::Draft {
            self.ws.routes[idx.0].phase = RoutePhase::CandidateSubmitted;
            self.ws.routes[idx.0].waiting_since_ms = None;
        } else if !trimmed_text.is_empty() {
            self.ws.routes[idx.0].candidate = Some(CandidateAnswer {
                answer: trimmed_text.clone(),
                evidence: String::new(),
                confidence: "medium".to_owned(),
            });
            if self.ws.board[idx.0].is_none() {
                self.ws.board[idx.0] = Some(BoardEntry {
                    text: truncate_chars(&trimmed_text, 180),
                });
            }
            self.ws.routes[idx.0].phase = RoutePhase::CandidateSubmitted;
            self.ws.routes[idx.0].waiting_since_ms = None;
        } else if can_continue && !self.ws.routes[idx.0].sent_targets.is_empty() {
            self.ws.routes[idx.0].phase = RoutePhase::WaitingForPeers;
            self.ws.routes[idx.0].waiting_since_ms = Some(now_ms);
        } else if can_continue {
            self.ws.routes[idx.0].step_index += 1;
            self.ws.routes[idx.0].pending_continuation_note = Some(match locale {
                PromptLocale::Zh => {
                    format!("你的路线标识为 {label}。请继续完成推导。{candidate_instruction}")
                }
                PromptLocale::En => format!(
                    "Your route label is {label}. Please continue and complete your derivation. {candidate_instruction}"
                ),
            });
            self.ws.routes[idx.0].phase = RoutePhase::ReadyToContinue;
        } else {
            self.ws.routes[idx.0].phase = RoutePhase::CandidateSubmitted;
        }

        self.poll_next_actions(now_ms)
    }

    #[napi]
    pub fn fail_route_step(
        &mut self,
        route_id: String,
        step_index: u32,
        error_message: String,
        now_ms: f64,
    ) -> Vec<CoordinatorAction> {
        let total = self.ws.route_count();
        let Some(failed_idx) = RouteId::parse(&route_id, total) else {
            return Vec::new();
        };
        if self.ws.routes[failed_idx.0].phase != RoutePhase::RunningStep
            || self.ws.routes[failed_idx.0].step_index != step_index
        {
            return Vec::new();
        }

        let _ = self.ws.routes[failed_idx.0].scanner.finish_step();
        self.ws.routes[failed_idx.0].phase = RoutePhase::Failed;
        self.ws.routes[failed_idx.0].last_error = Some(error_message);
        self.ws.routes[failed_idx.0].inbox.clear();
        self.ws.routes[failed_idx.0].current_step_reasoning.clear();
        self.ws.routes[failed_idx.0].current_step_reasoning_chars = 0;
        self.ws.routes[failed_idx.0].active_external_tools = 0;

        let mut actions = Vec::new();
        if self.cfg.communication_enabled {
            let failed_label = failed_idx.as_str();
            let notice = match self.cfg.locale {
                PromptLocale::Zh => format!(
                    "路线 {failed_label} 因连接异常已离线，无需等待其回复，请基于现有依据独立核验。"
                ),
                PromptLocale::En => format!(
                    "Route {failed_label} went offline due to a connection error. Do not wait for its reply; verify independently using available evidence."
                ),
            };
            for peer in (0..total).map(RouteId) {
                if peer == failed_idx {
                    continue;
                }
                if self.ws.routes[peer.0].sent_targets.contains(&failed_idx) {
                    self.deliver_peer_message(
                        None,
                        peer,
                        MessageKind::SystemNotice,
                        notice.clone(),
                        now_ms,
                        &mut actions,
                    );
                }
            }
        }

        actions.extend(self.poll_next_actions(now_ms));
        actions
    }

    #[napi]
    pub fn complete_summary(
        &mut self,
        summary_seq: u32,
        raw_summary_markdown: String,
        now_ms: f64,
    ) -> SummaryPublication {
        let Some(summary) = self
            .active_summary
            .take_if(|summary| summary.seq == summary_seq)
        else {
            return SummaryPublication::default();
        };
        if summary.interaction_kind.is_none() {
            self.last_progress_summary_at_ms = Some(now_ms);
        }

        let normalized = normalize_summary_section(&raw_summary_markdown);
        if normalized.is_empty() {
            return SummaryPublication {
                markdown: None,
                unavailable_interaction_kind: summary
                    .interaction_kind
                    .map(|kind| kind.label().to_owned()),
            };
        }
        if let Some(title) = extract_bold_title(&normalized) {
            self.ws.published_titles.push(title);
        }
        SummaryPublication {
            markdown: Some(normalized),
            unavailable_interaction_kind: None,
        }
    }

    #[napi]
    pub fn complete_synthesis(&mut self) -> CoordinatorAction {
        self.stage = TurnStage::Finished;
        CoordinatorAction {
            kind: "finish".to_owned(),
            route_id: None,
            step_index: None,
            summary_seq: None,
            prompt: None,
            reason: None,
            claim_id: None,
        }
    }

    fn candidate_instruction(&self) -> &'static str {
        match (
            self.cfg.locale,
            self.cfg.communication_mode == CommunicationMode::Draft,
        ) {
            (PromptLocale::Zh, true) => "完成核查后，在草稿正文中写出候选结论与关键依据。",
            (PromptLocale::Zh, false) => {
                "完成核查后，调用 `submit_candidate` 提交候选结论与关键依据。"
            }
            (PromptLocale::En, true) => {
                "Once verification is complete, write your candidate conclusion and key evidence in the draft body."
            }
            (PromptLocale::En, false) => {
                "Once verification is complete, call `submit_candidate` with your candidate conclusion and key evidence."
            }
        }
    }

    fn tool_communication_route(&self, route_id: &str, step_index: u32) -> Option<RouteId> {
        let sender = RouteId::parse(route_id, self.ws.route_count())?;
        let route = &self.ws.routes[sender.0];
        (self.cfg.communication_enabled
            && self.cfg.communication_mode == CommunicationMode::Tools
            && self.stage == TurnStage::Exploring
            && route.phase == RoutePhase::RunningStep
            && route.step_index == step_index)
            .then_some(sender)
    }

    fn record_status(&mut self, sender: RouteId, text: String) {
        self.ws
            .summary_window
            .milestones
            .push(truncate_chars(&text, 220));
        if let Some(slot) = self.ws.board.get_mut(sender.0) {
            *slot = Some(BoardEntry { text });
        }
    }

    fn lookup_verifier_tier(&self, verifier_ref: &str) -> Option<EvidenceTier> {
        let trimmed = verifier_ref.trim();
        self.ws
            .scratchpad
            .iter()
            .find(|entry| entry.short_id.eq_ignore_ascii_case(trimmed))
            .map(|entry| entry.evidence_tier)
    }

    fn in_independent_phase(&self, now_ms: f64, started_at: f64) -> bool {
        self.cfg.independent_explore_ms > 0.0
            && (now_ms - started_at) < self.cfg.independent_explore_ms
    }

    fn flush_deferred_peer_sends_if_ready(
        &mut self,
        now_ms: f64,
        started_at: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        if self.in_independent_phase(now_ms, started_at) {
            return;
        }
        while let Some(msg) = self.deferred_peer_sends.pop_front() {
            for target in msg.targets {
                self.deliver_peer_message(
                    Some(msg.sender),
                    target,
                    msg.kind,
                    msg.body.clone(),
                    now_ms,
                    actions,
                );
            }
        }
    }

    fn try_schedule_dynamic_spawns(
        &mut self,
        now_ms: f64,
        started_at: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        let elapsed = now_ms - started_at;
        while let Some(req) = plan_dynamic_spawn(
            self.cfg.policy,
            &self.ws.claim_graph,
            &self.ledger,
            self.ws.route_count(),
            self.cfg.max_routes,
            elapsed,
            self.cfg.locale,
        ) {
            let spawned_id = self
                .ws
                .add_dynamic_route(self.cfg.max_steps_per_route, Some(req.focus_prompt));
            self.ws.claim_graph.mark_spawned_for_claim(&req.claim_id);
            self.ledger.record_route_spawned();
            actions.push(CoordinatorAction {
                kind: "spawn_route".to_owned(),
                route_id: Some(spawned_id.as_str().to_owned()),
                step_index: None,
                summary_seq: None,
                prompt: None,
                reason: None,
                claim_id: Some(req.claim_id),
            });
        }
    }

    fn record_peer_send(
        &mut self,
        sender: RouteId,
        targets: &[RouteId],
        kind: MessageKind,
        body: String,
        now_ms: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        let started_at = *self.started_at_ms.get_or_insert(now_ms);
        let defer = self.in_independent_phase(now_ms, started_at);

        for &target in targets {
            if !self.ws.routes[sender.0].sent_targets.contains(&target) {
                self.ws.routes[sender.0].sent_targets.push(target);
            }
            if !defer {
                self.deliver_peer_message(
                    Some(sender),
                    target,
                    kind,
                    body.clone(),
                    now_ms,
                    actions,
                );
            }
        }
        if defer && !targets.is_empty() {
            self.deferred_peer_sends.push_back(DeferredPeerSend {
                sender,
                targets: targets.to_vec(),
                kind,
                body: body.clone(),
            });
        }
        let body = truncate_chars(&body, 280);
        let recipients = targets
            .iter()
            .map(|target| target.as_str())
            .collect::<Vec<_>>()
            .join(",");
        self.ws.interaction_log.push(format!(
            "{} -> {recipients}: [{}] {body}",
            sender.as_str(),
            kind.label()
        ));
        self.pending_interactions.push_back(PendingInteraction {
            kind,
            body,
            observed_at_ms: now_ms,
        });
    }

    fn deliver_peer_message(
        &mut self,
        from: Option<RouteId>,
        to: RouteId,
        kind: MessageKind,
        body: String,
        now_ms: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        let can_continue = self.ws.routes[to.0].can_continue();
        if self.ws.routes[to.0].phase == RoutePhase::Failed
            || (self.ws.routes[to.0].phase == RoutePhase::CandidateSubmitted
                && (!can_continue || kind == MessageKind::SystemNotice))
        {
            return;
        }
        self.ws.routes[to.0]
            .inbox
            .push_back(PeerMessage { from, kind, body });
        let candidate_instruction = self.candidate_instruction();
        let locale = self.cfg.locale;
        let label = to.as_str();

        match self.ws.routes[to.0].phase {
            RoutePhase::RunningStep => {
                let elapsed = now_ms - self.ws.routes[to.0].step_started_at_ms;
                let chars = self.ws.routes[to.0].current_step_reasoning_chars;
                let no_external_tools = self.ws.routes[to.0].active_external_tools == 0;
                if kind == MessageKind::Counterexample
                    && can_continue
                    && no_external_tools
                    && elapsed >= self.cfg.preempt_after_ms
                    && chars >= self.cfg.preempt_min_chars
                {
                    let aborted_step = self.ws.routes[to.0].step_index;
                    let _ = self.ws.routes[to.0].scanner.finish_step();
                    self.ws.routes[to.0].current_step_reasoning_chars = 0;
                    let partial = truncate_chars(
                        &std::mem::take(&mut self.ws.routes[to.0].current_step_reasoning),
                        1_600,
                    );
                    let unread = self.ws.routes[to.0]
                        .drain_inbox_formatted(locale)
                        .unwrap_or_default();
                    let board = self.ws.format_board(to, None, locale);
                    self.ws.routes[to.0].step_digests.push(match locale {
                        PromptLocale::Zh => {
                            format!(
                                "Step {aborted_step} (阶段草稿): {}",
                                truncate_chars(&partial, 500)
                            )
                        }
                        PromptLocale::En => format!(
                            "Step {aborted_step} (partial draft): {}",
                            truncate_chars(&partial, 500)
                        ),
                    });
                    self.ws.routes[to.0].step_index += 1;
                    self.ws.routes[to.0].pending_continuation_note = Some(match locale {
                        PromptLocale::Zh => format!(
                            "你的路线标识为 {label}。\n你刚才推演到中途的阶段草稿如下：\n<draft>\n{partial}\n</draft>\n\n此时收到紧急同伴消息：\n{unread}\n\n当前各路近况：\n{board}\n请核查反例或证据，修正推导。{candidate_instruction}"
                        ),
                        PromptLocale::En => format!(
                            "Your route label is {label}.\nYour partial reasoning draft so far:\n<draft>\n{partial}\n</draft>\n\nAn urgent peer message arrived:\n{unread}\n\nCurrent peer status board:\n{board}\nPlease inspect the counterexample or evidence and revise your derivation accordingly. {candidate_instruction}"
                        ),
                    });
                    self.ws.routes[to.0].phase = RoutePhase::ReadyToContinue;
                    actions.push(CoordinatorAction {
                        kind: "abort_step".to_owned(),
                        route_id: Some(label.to_owned()),
                        step_index: Some(aborted_step),
                        summary_seq: None,
                        prompt: None,
                        reason: Some("counterexample_preempt".to_owned()),
                        claim_id: None,
                    });
                }
            }
            RoutePhase::WaitingForPeers => {
                if can_continue {
                    let unread = self.ws.routes[to.0]
                        .drain_inbox_formatted(locale)
                        .unwrap_or_default();
                    let board = self.ws.format_board(to, None, locale);
                    self.ws.routes[to.0].step_index += 1;
                    self.ws.routes[to.0].waiting_since_ms = None;
                    self.ws.routes[to.0].pending_continuation_note = Some(match locale {
                        PromptLocale::Zh => format!(
                            "你的路线标识为 {label}。\n{unread}\n\n当前各路近况：\n{board}\n请结合新消息继续推导。{candidate_instruction}"
                        ),
                        PromptLocale::En => format!(
                            "Your route label is {label}.\n{unread}\n\nCurrent peer status board:\n{board}\nPlease incorporate the new message(s) and continue your derivation. {candidate_instruction}"
                        ),
                    });
                    self.ws.routes[to.0].phase = RoutePhase::ReadyToContinue;
                }
            }
            RoutePhase::CandidateSubmitted if kind != MessageKind::SystemNotice => {
                let unread = self.ws.routes[to.0]
                    .drain_inbox_formatted(locale)
                    .unwrap_or_default();
                let prev_answer = self.ws.routes[to.0]
                    .candidate
                    .as_ref()
                    .map(|c| truncate_chars(&c.answer, 500))
                    .unwrap_or_default();
                self.ws.routes[to.0].step_index += 1;
                self.ws.routes[to.0].pending_continuation_note = Some(match locale {
                    PromptLocale::Zh => format!(
                        "你的路线标识为 {label}。你此前提交的候选结论为：\n{prev_answer}\n\n同伴随后发来了新的核查消息：\n{unread}\n请核对当前结论并回应消息。{candidate_instruction}"
                    ),
                    PromptLocale::En => format!(
                        "Your route label is {label}. Your previously submitted candidate conclusion was:\n{prev_answer}\n\nA peer sent a new verification message:\n{unread}\nPlease review your conclusion against this message and respond if needed. {candidate_instruction}"
                    ),
                });
                self.ws.routes[to.0].phase = RoutePhase::ReadyToContinue;
            }
            _ => {}
        }
    }

    fn launch_ready_routes(&mut self, now_ms: f64, actions: &mut Vec<CoordinatorAction>) {
        let total = self.ws.route_count();
        for idx in (0..total).map(RouteId) {
            let route = &mut self.ws.routes[idx.0];
            match route.phase {
                RoutePhase::PendingStart => {
                    route.phase = RoutePhase::RunningStep;
                    route.step_started_at_ms = now_ms;
                    let prompt = route.pending_continuation_note.take();
                    actions.push(CoordinatorAction {
                        kind: "start_step".to_owned(),
                        route_id: Some(idx.as_str().to_owned()),
                        step_index: Some(0),
                        summary_seq: None,
                        prompt,
                        reason: None,
                        claim_id: None,
                    });
                }
                RoutePhase::ReadyToContinue => {
                    route.phase = RoutePhase::RunningStep;
                    route.step_started_at_ms = now_ms;
                    route.scanner = Default::default();
                    let prompt = route.pending_continuation_note.take();
                    actions.push(CoordinatorAction {
                        kind: "start_step".to_owned(),
                        route_id: Some(idx.as_str().to_owned()),
                        step_index: Some(route.step_index),
                        summary_seq: None,
                        prompt,
                        reason: None,
                        claim_id: None,
                    });
                }
                _ => {}
            }
        }
    }

    fn break_mutual_wait_if_needed(&mut self, now_ms: f64, actions: &mut Vec<CoordinatorAction>) {
        let any_active = self.ws.routes.iter().any(|r| {
            matches!(
                r.phase,
                RoutePhase::PendingStart | RoutePhase::RunningStep | RoutePhase::ReadyToContinue
            )
        });
        if any_active {
            return;
        }
        let earliest = self
            .ws
            .routes
            .iter()
            .filter(|r| r.phase == RoutePhase::WaitingForPeers)
            .min_by(|a, b| {
                a.waiting_since_ms
                    .unwrap_or(now_ms)
                    .total_cmp(&b.waiting_since_ms.unwrap_or(now_ms))
            })
            .map(|r| r.route);

        if let Some(target) = earliest {
            let locale = self.cfg.locale;
            let board = self.ws.format_board(target, None, locale);
            let candidate_instruction = self.candidate_instruction();
            let label = target.as_str();
            let route = &mut self.ws.routes[target.0];
            if route.can_continue() {
                let unread = route.drain_inbox_formatted(locale).unwrap_or_default();
                route.step_index += 1;
                route.waiting_since_ms = None;
                route.pending_continuation_note = Some(match locale {
                    PromptLocale::Zh => format!(
                        "你的路线标识为 {label}。当前同伴也在等待进一步结论，请结合现有材料独立完成核验。{candidate_instruction}\n{unread}\n当前各路近况：\n{board}"
                    ),
                    PromptLocale::En => format!(
                        "Your route label is {label}. Peer routes are also waiting for further results; please complete verification independently using the available material. {candidate_instruction}\n{unread}\nCurrent peer status board:\n{board}"
                    ),
                });
                route.phase = RoutePhase::ReadyToContinue;
                self.launch_ready_routes(now_ms, actions);
            } else {
                route.phase = RoutePhase::CandidateSubmitted;
            }
        }
    }

    fn should_stop_exploring(&self, now_ms: f64, started_at: f64) -> bool {
        let any_unread_counterexample = self
            .ws
            .routes
            .iter()
            .any(|r| r.phase != RoutePhase::Failed && r.has_unread_counterexample());
        if any_unread_counterexample {
            return false;
        }

        let all_settled = self.ws.routes.iter().all(|r| {
            matches!(r.phase, RoutePhase::CandidateSubmitted | RoutePhase::Failed)
                && r.inbox.is_empty()
        });
        if all_settled {
            return true;
        }

        if now_ms - started_at < self.cfg.min_explore_ms {
            return false;
        }
        let all_inboxes_clear = self
            .ws
            .routes
            .iter()
            .all(|r| r.phase == RoutePhase::Failed || r.inbox.is_empty());
        if !all_inboxes_clear {
            return false;
        }

        if self.claim_graph_enabled() && self.ws.claim_graph.has_unresolved_blocking_or_challenged()
        {
            return false;
        }

        let total = self.ws.route_count();
        if total >= 3 {
            let quorum = (total * 3).div_ceil(4);
            let submitted: Vec<&CandidateAnswer> = self
                .ws
                .routes
                .iter()
                .filter(|r| r.phase == RoutePhase::CandidateSubmitted)
                .filter_map(|r| r.candidate.as_ref())
                .collect();
            if submitted.len() >= quorum {
                let mut counts = HashMap::<String, usize>::new();
                for cand in submitted {
                    let key = normalize_consensus_key(&cand.answer);
                    if !key.is_empty() {
                        *counts.entry(key).or_insert(0) += 1;
                    }
                }
                if counts.values().any(|&c| c >= quorum) {
                    return true;
                }
            }
        }
        false
    }

    fn abort_running_routes(&mut self, actions: &mut Vec<CoordinatorAction>, reason: &str) {
        let total = self.ws.route_count();
        let locale = self.cfg.locale;
        for idx in (0..total).map(RouteId) {
            let route = &mut self.ws.routes[idx.0];
            if route.phase == RoutePhase::RunningStep {
                let _ = route.scanner.finish_step();
                route.current_step_reasoning_chars = 0;
                let partial =
                    truncate_chars(&std::mem::take(&mut route.current_step_reasoning), 800);
                if !partial.is_empty() {
                    let step_idx = route.step_index;
                    route.step_digests.push(match locale {
                        PromptLocale::Zh => format!("Step {step_idx} (收尾摘录): {partial}"),
                        PromptLocale::En => format!("Step {step_idx} (final excerpt): {partial}"),
                    });
                }
                let step = route.step_index;
                route.phase = RoutePhase::CandidateSubmitted;
                actions.push(CoordinatorAction {
                    kind: "abort_step".to_owned(),
                    route_id: Some(idx.as_str().to_owned()),
                    step_index: Some(step),
                    summary_seq: None,
                    prompt: None,
                    reason: Some(reason.to_owned()),
                    claim_id: None,
                });
            } else if matches!(
                route.phase,
                RoutePhase::PendingStart
                    | RoutePhase::ReadyToContinue
                    | RoutePhase::WaitingForPeers
            ) {
                route.phase = RoutePhase::CandidateSubmitted;
            }
        }
    }

    fn has_running_routes(&self) -> bool {
        self.ws
            .routes
            .iter()
            .any(|r| r.phase == RoutePhase::RunningStep)
    }

    fn all_routes_failed_without_progress(&self) -> bool {
        self.ws.routes.iter().all(|r| {
            r.phase == RoutePhase::Failed && r.candidate.is_none() && r.step_digests.is_empty()
        })
    }

    fn progress_summary_due(&self, now_ms: f64, started_at: f64) -> bool {
        let tool_due = self
            .ws
            .summary_window
            .first_tool_at_ms
            .is_some_and(|event_at| now_ms - event_at >= self.cfg.interaction_debounce_ms);
        tool_due
            || match self.last_progress_summary_at_ms {
                None => now_ms - started_at >= self.cfg.first_summary_ms,
                Some(last) => now_ms - last >= self.cfg.summary_interval_ms,
            }
    }

    fn next_summary_action(&mut self, now_ms: f64, started_at: f64) -> Option<CoordinatorAction> {
        if self.active_summary.is_some() {
            return None;
        }
        let flush = self.stage == TurnStage::AwaitingSynthesis;
        let progress_due = self.ws.summary_window.has_material()
            && (flush || self.progress_summary_due(now_ms, started_at));
        let interaction = if progress_due && !flush {
            None
        } else {
            self.pending_interactions.pop_front_if(|event| {
                flush || now_ms - event.observed_at_ms >= self.cfg.interaction_debounce_ms
            })
        };

        let locale = self.cfg.locale;
        let (material, interaction_kind) = if let Some(event) = interaction {
            let msg = match locale {
                PromptLocale::Zh => format!(
                    "请聚焦这一次核查交流，概括其具体问题或依据：\n[{}] {}",
                    event.kind.label(),
                    event.body
                ),
                PromptLocale::En => format!(
                    "Focus on this verification exchange and summarize the concrete question, counterexample, or evidence:\n[{}] {}",
                    event.kind.label(),
                    event.body
                ),
            };
            (msg, Some(event.kind))
        } else if progress_due {
            let window = self.ws.summary_window.take_snapshot();
            (format_progress_material(&window, locale), None)
        } else {
            return None;
        };

        let seq = self.next_summary_seq;
        self.next_summary_seq += 1;
        self.active_summary = Some(ActiveSummary {
            seq,
            interaction_kind,
        });
        Some(CoordinatorAction {
            kind: "run_summary".to_owned(),
            route_id: None,
            step_index: None,
            summary_seq: Some(seq),
            prompt: Some(self.format_summary_prompt(material)),
            reason: None,
            claim_id: None,
        })
    }

    fn format_summary_prompt(&self, material: String) -> String {
        let mut sections = Vec::new();
        match self.cfg.locale {
            PromptLocale::Zh => {
                sections.push(format!(
                    "用户问题：\n{}",
                    truncate_chars(&self.cfg.user_question, 1_200)
                ));
                if !self.ws.published_titles.is_empty() {
                    sections.push(format!(
                        "前面已经展示过的思考小节标题（请勿重复相同主题）：\n- {}",
                        self.ws.published_titles.join("\n- ")
                    ));
                }
                sections.push(material);
                sections.push(
                    "请站在单一思考者的视角，用与“用户问题”相同的语言，仅输出一节思考摘要。严格遵守以下格式：\n**简短主题标题（不超过16字，禁用井号#）**\n\n2至4句自然段。若有具体数值、反例或关键条件核对结果则直接写出；若仍处于推演铺陈阶段，可自然概括当前正在梳理的约束、试探的方向或评估的路径。绝对不要提及“路线”、“同伴”、“收件箱”、“工具调用”等后台词汇。".to_owned(),
                );
            }
            PromptLocale::En => {
                sections.push(format!(
                    "User question:\n{}",
                    truncate_chars(&self.cfg.user_question, 1_200)
                ));
                if !self.ws.published_titles.is_empty() {
                    sections.push(format!(
                        "Previously shown thinking section titles (do not repeat the same topic):\n- {}",
                        self.ws.published_titles.join("\n- ")
                    ));
                }
                sections.push(material);
                sections.push(
                    "Write a single thinking-progress section from the perspective of one unified thinker, in the same language as the user question. Strictly follow this format:\n**Short topic heading (at most 10 words, no # markers)**\n\n2 to 4 concise sentences in one paragraph. State concrete numbers, counterexamples, or verified conditions directly when available; if still exploring, naturally summarize the constraints being checked, candidate angles, or approaches under evaluation. Never mention internal mechanics such as routes, peers, inboxes, or tool calls.".to_owned(),
                );
            }
        }
        sections.join("\n\n")
    }

    fn build_synthesis_prompt(&self) -> String {
        let total = self.ws.route_count();
        let locale = self.cfg.locale;
        let mut parts = Vec::new();
        parts.push(match locale {
            PromptLocale::Zh => "以下是针对当前用户问题的多路并行深度探索、交叉核验与验算汇总（仅供你在后台综合裁决，向用户作答时请直接给出清晰、严谨、完整的最终答复，不要提及路线编号或后台协作机制）：".to_owned(),
            PromptLocale::En => "Below is the synthesized record from parallel deep exploration, cross-checking, and verification for the user's question (for internal adjudication only—reply directly to the user with a clear, rigorous, complete final answer, and never mention route labels or internal collaboration mechanics):".to_owned(),
        });

        for idx in (0..total).map(RouteId) {
            let r = &self.ws.routes[idx.0];
            let label = idx.as_str();
            if let Some(cand) = &r.candidate {
                let mut block = match locale {
                    PromptLocale::Zh => format!(
                        "【探索分支 {label} · 置信度 {}】\n候选结论：{}\n",
                        cand.confidence, cand.answer
                    ),
                    PromptLocale::En => format!(
                        "[Exploration Branch {label} · confidence {}]\nCandidate answer: {}\n",
                        cand.confidence, cand.answer
                    ),
                };
                if !cand.evidence.is_empty() {
                    match locale {
                        PromptLocale::Zh => {
                            block.push_str(&format!("关键依据：{}\n", cand.evidence))
                        }
                        PromptLocale::En => {
                            block.push_str(&format!("Key evidence: {}\n", cand.evidence))
                        }
                    }
                }
                parts.push(block);
            } else if !r.step_digests.is_empty() {
                parts.push(match locale {
                    PromptLocale::Zh => {
                        format!(
                            "【探索分支 {label} · 阶段推演】\n{}",
                            r.step_digests.join("\n")
                        )
                    }
                    PromptLocale::En => {
                        format!(
                            "[Exploration Branch {label} · step notes]\n{}",
                            r.step_digests.join("\n")
                        )
                    }
                });
            }
        }

        if !self.ws.claim_graph.is_empty() {
            let graph_summary = self.ws.claim_graph.format_summary(locale, None);
            parts.push(match locale {
                PromptLocale::Zh => format!("【全局命题与证据依赖图】\n{graph_summary}"),
                PromptLocale::En => format!("[Global Claim & Evidence Graph]\n{graph_summary}"),
            });
        }

        if !self.ws.interaction_log.is_empty() {
            parts.push(match locale {
                PromptLocale::Zh => format!(
                    "【分支间反例与条件核查记录】\n- {}",
                    self.ws.interaction_log.join("\n- ")
                ),
                PromptLocale::En => format!(
                    "[Inter-branch Counterexamples & Condition Checks]\n- {}",
                    self.ws.interaction_log.join("\n- ")
                ),
            });
        }

        if !self.ws.scratchpad.is_empty() {
            let items: Vec<String> = self
                .ws
                .scratchpad
                .iter()
                .map(|s| {
                    format!(
                        "[{} · {} · {}({})] {}",
                        s.short_id,
                        s.evidence_tier.label(locale),
                        s.tool_name,
                        s.args_preview,
                        truncate_chars(&s.output, 600)
                    )
                })
                .collect();
            parts.push(match locale {
                PromptLocale::Zh => format!("【后台验算记录（高权重证据）】\n{}", items.join("\n")),
                PromptLocale::En => {
                    format!(
                        "[Verification Tool Results (High-Weight Evidence)]\n{}",
                        items.join("\n")
                    )
                }
            });
        }

        parts.push(match locale {
            PromptLocale::Zh => "请仔细甄别上述各分支结论、全局命题图（已验证/已证伪/依赖失效状态）与高权重验算记录（确定性验证器或经核实的反例优先于未经验证的多数票），直接向用户输出最终回答。".to_owned(),
            PromptLocale::En => "Carefully evaluate the branch conclusions, global claim graph (verified/refuted/stale statuses), and high-weight verification records above (prioritize deterministic verifiers and verified counterexamples over unverified majority votes), and output the final answer directly to the user.".to_owned(),
        });
        parts.join("\n\n")
    }
}

fn is_deduplicable_tool(tool_name: &str) -> bool {
    !tool_name.contains("automation")
        && !tool_name.contains("browser")
        && !tool_name.contains("computer")
        && tool_name != "generate_image"
}

fn format_progress_material(window: &SummaryWindow, locale: PromptLocale) -> String {
    let mut sections = Vec::new();
    if !window.milestones.is_empty() {
        sections.push(match locale {
            PromptLocale::Zh => format!("本阶段进展：\n- {}", window.milestones.join("\n- ")),
            PromptLocale::En => format!(
                "Milestones in this phase:\n- {}",
                window.milestones.join("\n- ")
            ),
        });
    }
    if !window.tool_events.is_empty() {
        sections.push(match locale {
            PromptLocale::Zh => {
                format!(
                    "本阶段后台验算结果：\n- {}",
                    window.tool_events.join("\n- ")
                )
            }
            PromptLocale::En => format!(
                "Verification tool results in this phase:\n- {}",
                window.tool_events.join("\n- ")
            ),
        });
    }
    let excerpts: Vec<_> = window
        .route_excerpts
        .iter()
        .map(|excerpt| excerpt.trim())
        .filter(|excerpt| !excerpt.is_empty())
        .map(|excerpt| match locale {
            PromptLocale::Zh => format!("[探索片段] {}", truncate_chars(excerpt, 450)),
            PromptLocale::En => format!("[Excerpt] {}", truncate_chars(excerpt, 450)),
        })
        .collect();
    if !excerpts.is_empty() {
        sections.push(match locale {
            PromptLocale::Zh => format!("本阶段后台推演摘录：\n{}", excerpts.join("\n")),
            PromptLocale::En => {
                format!("Reasoning excerpts in this phase:\n{}", excerpts.join("\n"))
            }
        });
    }
    sections.join("\n\n")
}

fn normalize_consensus_key(answer: &str) -> String {
    let trimmed = answer.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let first_line = trimmed.lines().next().unwrap_or(trimmed).trim();
    first_line
        .chars()
        .filter(|c| !c.is_whitespace())
        .take(64)
        .collect::<String>()
        .to_lowercase()
}

fn normalize_summary_section(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut lines = trimmed.lines();
    let Some(first_raw) = lines.next() else {
        return String::new();
    };
    let clean_title = first_raw
        .trim()
        .trim_start_matches('#')
        .trim()
        .trim_matches('*')
        .trim();
    let rest = lines.collect::<Vec<_>>().join("\n").trim().to_owned();

    if clean_title.is_empty() {
        return rest;
    }
    if rest.is_empty() {
        return format!("**{clean_title}**");
    }
    format!("**{clean_title}**\n\n{rest}")
}

fn extract_bold_title(normalized: &str) -> Option<String> {
    let first = normalized.lines().next()?.trim();
    let inner = first.strip_prefix("**")?.strip_suffix("**")?.trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> CoordinatorConfig {
        CoordinatorConfig {
            user_question: "设 a+b+c=3，判断 (ab)^(4/3)+(bc)^(4/3)+(ca)^(4/3) >= 3 是否恒成立"
                .to_owned(),
            communication_enabled: Some(true),
            communication_mode: None,
            max_steps_per_route: Some(4),
            first_summary_ms: Some(6_000.0),
            summary_interval_ms: Some(14_000.0),
            interaction_debounce_ms: Some(2_500.0),
            preempt_after_ms: Some(12_000.0),
            preempt_min_chars: Some(100),
            min_explore_ms: Some(10_000.0),
            max_explore_ms: Some(120_000.0),
            ..Default::default()
        }
    }

    #[test]
    fn parses_inline_tags_across_arbitrary_chunk_boundaries() {
        let mut scanner = crate::scanner::InlineTagScanner::default();
        let first = scanner.push(RouteId(1), 4, "先看边界 a<中文参数 <sta");
        assert!(first.signals.is_empty());
        assert_eq!(first.prose, "先看边界 a<中文参数 ");
        let s1 = scanner.push(
            RouteId(1),
            4,
            "tus>测试含负实数情形</status> 继续算 <send to=\"A",
        );
        assert_eq!(s1.prose, " 继续算 ");
        assert_eq!(
            s1.signals,
            vec![InlineSignal::Status {
                text: "测试含负实数情形".to_owned()
            }]
        );
        let s2 = scanner.push(
            RouteId(1),
            4,
            "\" kind=\"counterexample\">取 (3,1,-1) 首项超 3</send> 后面继续想",
        );
        assert_eq!(s2.prose, " 后面继续想");
        assert_eq!(
            s2.signals,
            vec![InlineSignal::Send {
                targets: vec![RouteId(0)],
                kind: MessageKind::Counterexample,
                body: "取 (3,1,-1) 首项超 3".to_owned(),
            }]
        );
    }

    #[test]
    fn launches_four_routes_with_identical_initial_state_and_preempts_on_counterexample() {
        let mut coord = ProCoordinator::new(test_config());
        assert_eq!(coord.shared_system_prompt(), coord.shared_system_prompt());

        let initial = coord.poll_next_actions(0.0);
        assert_eq!(initial.len(), 4);
        assert!(
            initial
                .iter()
                .all(|a| a.kind == "start_step" && a.step_index == Some(0) && a.prompt.is_none())
        );

        let long_thought = "<status>正面推导局部凸性</status>".to_owned() + &"推导细节".repeat(40);
        let _ = coord.push_reasoning_batch("A".to_owned(), 0, long_thought, 4_000.0);

        let check =
            coord.resolve_tool_call("B".to_owned(), 0, "check_peers".to_owned(), "{}".to_owned());
        assert_eq!(check.kind, "immediate");
        assert!(check.output.unwrap().contains("正面推导局部凸性"));

        let b_actions = coord.push_reasoning_batch(
            "B".to_owned(),
            0,
            "<send to=\"A\" kind=\"counterexample\">代入 (3,1,-1) 不成立</send> 我继续算别的"
                .to_owned(),
            13_000.0,
        );

        assert!(b_actions.iter().any(|a| {
            a.kind == "abort_step" && a.route_id.as_deref() == Some("A") && a.step_index == Some(0)
        }));
        let a_restart = b_actions
            .iter()
            .find(|a| {
                a.kind == "start_step"
                    && a.route_id.as_deref() == Some("A")
                    && a.step_index == Some(1)
            })
            .expect("A should restart on step 1");
        assert!(
            a_restart
                .prompt
                .as_ref()
                .unwrap()
                .contains("代入 (3,1,-1) 不成立")
        );
    }

    #[test]
    fn adaptive_claim_graph_spawns_route_e_and_cascades_stale_on_refutation() {
        let mut coord = ProCoordinator::new(test_config());
        let _ = coord.poll_next_actions(0.0);

        let p1 = coord.propose_claim(
            "A".to_owned(),
            0,
            "边界 a -> 3 局部不等式成立".to_owned(),
            None,
            Some(true),
            None,
            None,
            500.0,
        );
        assert!(
            p1.actions
                .iter()
                .any(|a| a.kind == "spawn_route" && a.route_id.as_deref() == Some("E"))
        );
        assert!(p1.actions.iter().any(|a| a.kind == "start_step"
            && a.route_id.as_deref() == Some("E")
            && a.step_index == Some(0)));

        let _ = coord.propose_claim(
            "B".to_owned(),
            0,
            "全局不等式恒成立".to_owned(),
            Some(vec!["C1".to_owned()]),
            Some(false),
            None,
            None,
            600.0,
        );

        let r = coord.refute_claim(
            "E".to_owned(),
            0,
            "C1".to_owned(),
            "取 (2.99, 0.005, 0.005) 左式小于 3".to_owned(),
            None,
            800.0,
        );
        assert!(r.output.contains("C2"));
        let graph_view = coord
            .resolve_tool_call("A".to_owned(), 0, "query_graph".to_owned(), "{}".to_owned())
            .output
            .unwrap();
        assert!(graph_view.contains("已证伪"));
        assert!(graph_view.contains("依赖失效"));
    }
}
