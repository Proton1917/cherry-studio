mod scanner;
mod workspace;

use std::collections::VecDeque;

use napi_derive::napi;
use serde::Deserialize;

use crate::scanner::{InlineSignal, MessageKind, RouteIndex};
use crate::workspace::{
    BoardEntry, CandidateAnswer, PeerMessage, RoutePhase, ScratchpadEntry, SummaryWindow,
    ToolDedupSlot, Workspace, truncate_chars,
};

#[napi(object)]
#[derive(Clone, Debug)]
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
}

#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CoordinatorAction {
    /// `'start_step' | 'abort_step' | 'run_summary' | 'start_synthesis' | 'finish' | 'fail'`
    pub kind: String,
    pub route_id: Option<String>,
    pub step_index: Option<u32>,
    pub summary_seq: Option<u32>,
    pub prompt: Option<String>,
    pub reason: Option<String>,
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

#[derive(PartialEq, Eq)]
enum CommunicationMode {
    Inline,
    Tools,
    Draft,
}

struct ResolvedConfig {
    user_question: String,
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
}

impl From<CoordinatorConfig> for ResolvedConfig {
    fn from(raw: CoordinatorConfig) -> Self {
        Self {
            user_question: raw.user_question,
            communication_enabled: raw.communication_enabled.unwrap_or(true),
            communication_mode: match raw.communication_mode.as_deref() {
                Some("tools") => CommunicationMode::Tools,
                Some("draft") => CommunicationMode::Draft,
                _ => CommunicationMode::Inline,
            },
            max_steps_per_route: raw.max_steps_per_route.unwrap_or(6).max(1),
            first_summary_ms: raw.first_summary_ms.unwrap_or(6_000.0),
            summary_interval_ms: raw.summary_interval_ms.unwrap_or(14_000.0),
            interaction_debounce_ms: raw.interaction_debounce_ms.unwrap_or(2_500.0),
            preempt_after_ms: raw.preempt_after_ms.unwrap_or(12_000.0),
            preempt_min_chars: raw.preempt_min_chars.unwrap_or(2_400) as usize,
            min_explore_ms: raw.min_explore_ms.unwrap_or(10_000.0),
            max_explore_ms: raw.max_explore_ms.unwrap_or(240_000.0),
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

#[napi]
pub struct ProCoordinator {
    cfg: ResolvedConfig,
    ws: Workspace,
    stage: TurnStage,
    started_at_ms: Option<f64>,
    last_progress_summary_at_ms: Option<f64>,
    pending_interactions: VecDeque<PendingInteraction>,
    active_summary: Option<ActiveSummary>,
    next_summary_seq: u32,
}

#[napi]
impl ProCoordinator {
    #[napi(constructor)]
    pub fn new(config: CoordinatorConfig) -> Self {
        Self {
            cfg: ResolvedConfig::from(config),
            ws: Workspace::new(),
            stage: TurnStage::Exploring,
            started_at_ms: None,
            last_progress_summary_at_ms: None,
            pending_interactions: VecDeque::new(),
            active_summary: None,
            next_summary_seq: 1,
        }
    }

    /// Byte-identical across all four routes so Step 0 shares the provider prefix cache.
    #[napi]
    pub fn shared_system_prompt(&self) -> String {
        let collaboration = match (&self.cfg.communication_mode, self.cfg.communication_enabled) {
            (CommunicationMode::Inline, false) => return "四条独立推理路线正并行求解同一问题。请深入推导并在确认结论后调用 `submit_candidate` 提交最终候选答案与关键依据。".to_owned(),
            (CommunicationMode::Inline, true) => return [
                "四条同侪推理路线（A、B、C、D）正并行探索当前问题。各路自由选择切入角度，无需预设分工。",
                "1. 边想边发（零等待内联标签）：在思考过程中可随时写出 `<status>当前研究方向与已验条件</status>` 更新公共近况栏；发现反例、关键引理或需向同伴核实时，直接写出 `<send to=\"A|B|C|D|all\" kind=\"counterexample|question|evidence\">具体内容与算式</send>`，写完无需停顿，继续往下推导。",
                "2. 查看近况与收信：需要了解同伴研究方向、读取收件箱或查看共享工具验算记录时，调用 `check_peers` 工具。",
                "3. 提交候选结论：完成推导与必要的边界核查后，调用 `submit_candidate` 提交本路候选答案、核心依据与置信度。"
            ].join("\n"),
            (_, false) => "四条独立推理路线正并行求解同一问题。",
            (CommunicationMode::Tools, true) => "调用 `update_peer_status` 更新当前方向与已验条件。发现反例、关键引理或需核实的问题时，调用 `send_peer_message` 将具体内容发给指定路线或所有同伴，然后继续推导。调用 `check_peers` 查看近况、消息和共享验算结果。",
            (CommunicationMode::Draft, true) => "你的输出是供协作的草稿。在草稿中写出 `<status>当前研究方向与已验条件</status>` 更新近况，写出 `<send to=\"A|B|C|D|all\" kind=\"counterexample|question|evidence\">具体内容与算式</send>` 发送核查消息。竖线分隔可选值。等待回复时，发出标签后结束本次草稿。后续草稿会收到新消息和近况。",
        };
        [
            "四条推理路线（A、B、C、D）正并行探索当前问题。各路自由选择切入角度。",
            collaboration,
            self.candidate_instruction(),
        ]
        .join("\n")
    }

    #[napi]
    pub fn update_peer_status(&mut self, route_id: String, step_index: u32, text: String) -> String {
        if let Some(sender) = self.tool_communication_route(&route_id, step_index) {
            self.record_status(sender, text);
            "已更新近况。".to_owned()
        } else {
            "当前路线已结束近况更新。".to_owned()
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
        let mut actions = Vec::new();
        let output = if let Some(sender) = self.tool_communication_route(&route_id, step_index) {
            let targets = RouteIndex::parse_targets(&to, sender);
            let body = body.trim().to_owned();
            if targets.is_empty() || body.is_empty() {
                "请提供其他路线的标识及消息内容。"
            } else {
                let kind = MessageKind::parse(Some(&kind), &body);
                self.record_peer_send(sender, &targets, kind, body, now_ms, &mut actions);
                actions.extend(self.poll_next_actions(now_ms));
                "已登记消息，请继续推导。"
            }
        } else {
            "当前路线已结束消息发送。"
        };
        PeerSendResult { output: output.to_owned(), actions }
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
        self.ws.summary_window = SummaryWindow::default();
        self.pending_interactions.clear();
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
            if now_ms - started_at >= self.cfg.max_explore_ms {
                self.abort_running_routes(&mut actions, "explore_budget_reached");
                self.stage = TurnStage::AwaitingSynthesis;
            } else {
                self.launch_ready_routes(now_ms, &mut actions);
                self.break_mutual_wait_if_needed(now_ms, &mut actions);
                if self.should_stop_exploring(now_ms, started_at) {
                    self.abort_running_routes(&mut actions, "converged");
                    self.stage = TurnStage::AwaitingSynthesis;
                }
            }
        }

        if matches!(self.stage, TurnStage::Exploring | TurnStage::AwaitingSynthesis)
            && let Some(action) = self.next_summary_action(now_ms, started_at)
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
                    .unwrap_or_else(|| "All DeepSeek Pro routes failed".to_owned());
                actions.push(CoordinatorAction {
                    kind: "fail".to_owned(),
                    route_id: None,
                    step_index: None,
                    summary_seq: None,
                    prompt: None,
                    reason: Some(message),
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
        let Some(sender) = RouteIndex::parse(&route_id) else {
            return Vec::new();
        };
        let route_slot = &mut self.ws.routes[sender as usize];
        if route_slot.phase != RoutePhase::RunningStep || route_slot.step_index != step_index {
            return Vec::new();
        }

        let delta_chars = delta.chars().count();
        route_slot.total_reasoning_chars += delta_chars;
        let signals = if self.cfg.communication_enabled {
            let scanned = route_slot.scanner.push(sender, &delta);
            self.ws.summary_window.record_reasoning(sender, &scanned.prose);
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
        let Some(route_idx) = RouteIndex::parse(&route_id) else {
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some("Unknown route".to_owned()),
            };
        };

        if tool_name == "check_peers" {
            let filter = serde_json::from_str::<CheckPeersArgs>(&canonical_args)
                .ok()
                .and_then(|a| a.route)
                .and_then(|r| RouteIndex::parse(&r));
            let board_text = self.ws.format_board(route_idx, filter);
            let inbox_text = self.ws.routes[route_idx as usize]
                .drain_inbox_formatted()
                .unwrap_or_else(|| "收件箱暂无未读消息。".to_owned());
            let out = format!(
                "你的路线标识为 {}。\n当前各路近况：\n{}\n\n{}",
                route_idx.as_str(),
                board_text,
                inbox_text
            );
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some(out),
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
            let route_state = &mut self.ws.routes[route_idx as usize];
            if route_state.step_index == step_index
                && !route_state.inbox.is_empty()
                && step_index + 1 < self.cfg.max_steps_per_route
            {
                let unread = route_state.drain_inbox_formatted().unwrap_or_default();
                return ToolResolution {
                    kind: "immediate".to_owned(),
                    dedup_key: None,
                    output: Some(format!(
                        "暂缓结案：在提交前收到同伴发来的新消息，请先核查是否影响结论，确认后再调用 submit_candidate：\n{unread}"
                    )),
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
                self.ws.board[route_idx as usize] = Some(BoardEntry {
                    text: format!("已提交候选解：{}", truncate_chars(&answer, 180)),
                });
                self.ws.routes[route_idx as usize].candidate = Some(CandidateAnswer {
                    answer,
                    evidence,
                    confidence,
                });
            }
            return ToolResolution {
                kind: "immediate".to_owned(),
                dedup_key: None,
                output: Some("候选结论已登记。".to_owned()),
            };
        }

        if !is_deduplicable_tool(&tool_name) {
            self.ws.routes[route_idx as usize].active_external_tools += 1;
            return ToolResolution {
                kind: "execute".to_owned(),
                dedup_key: None,
                output: None,
            };
        }

        let dedup_key = format!("{tool_name}::{canonical_args}");
        match self.ws.tool_dedup.get(&dedup_key) {
            Some(ToolDedupSlot::Completed { short_id, output }) => {
                let mut combined = format!("[共享复用 {short_id}]\n{output}");
                if let Some(unread) = self.ws.routes[route_idx as usize].drain_inbox_formatted() {
                    combined.push_str("\n\n");
                    combined.push_str(&unread);
                }
                ToolResolution {
                    kind: "cached".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: Some(combined),
                }
            }
            Some(ToolDedupSlot::Inflight) => {
                self.ws.routes[route_idx as usize].active_external_tools += 1;
                ToolResolution {
                    kind: "inflight".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: None,
                }
            }
            None => {
                self.ws.routes[route_idx as usize].active_external_tools += 1;
                self.ws.tool_dedup.insert(dedup_key.clone(), ToolDedupSlot::Inflight);
                ToolResolution {
                    kind: "execute".to_owned(),
                    dedup_key: Some(dedup_key),
                    output: None,
                }
            }
        }
    }

    #[napi]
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
        let route_idx = RouteIndex::parse(&route_id).unwrap_or(RouteIndex::A);
        let route_state = &mut self.ws.routes[route_idx as usize];
        route_state.active_external_tools = route_state.active_external_tools.saturating_sub(1);

        if let Some(ToolDedupSlot::Completed { short_id, output }) = self.ws.tool_dedup.get(&dedup_key)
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

        if !is_error && !dedup_key.is_empty() && is_deduplicable_tool(&tool_name) {
            self.ws.tool_dedup.insert(
                dedup_key,
                ToolDedupSlot::Completed {
                    short_id: short_id.clone(),
                    output: raw_output.clone(),
                },
            );
        } else if !dedup_key.is_empty() {
            self.ws.tool_dedup.remove(&dedup_key);
        }

        self.ws.scratchpad.push(ScratchpadEntry {
            short_id: short_id.clone(),
            route: route_idx,
            tool_name: tool_name.clone(),
            args_preview: truncate_chars(&args_preview, 100),
            output: raw_output.clone(),
        });
        self.ws.summary_window.tool_events.push(format!(
            "[{} · {}] {}",
            short_id,
            tool_name,
            truncate_chars(&raw_output, 240)
        ));
        self.ws.summary_window.first_tool_at_ms.get_or_insert(now_ms);

        format!("[{short_id}]\n{raw_output}")
    }

    #[napi]
    pub fn release_inflight_tool(&mut self, route_id: String, dedup_key: Option<String>, clear_slot: bool) {
        if let Some(route_idx) = RouteIndex::parse(&route_id) {
            let route_state = &mut self.ws.routes[route_idx as usize];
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
        let Some(route_idx) = RouteIndex::parse(&route_id) else {
            return String::new();
        };
        let route_state = &mut self.ws.routes[route_idx as usize];
        route_state.drain_inbox_formatted().unwrap_or_default()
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
        let Some(idx) = RouteIndex::parse(&route_id) else {
            return Vec::new();
        };
        if self.ws.routes[idx as usize].phase != RoutePhase::RunningStep
            || self.ws.routes[idx as usize].step_index != step_index
        {
            return Vec::new();
        }

        let tail_prose = self.ws.routes[idx as usize].scanner.finish_step();
        if !tail_prose.is_empty() {
            self.ws.summary_window.record_reasoning(idx, &tail_prose);
            if self.cfg.communication_mode == CommunicationMode::Draft {
                self.ws.routes[idx as usize].current_step_reasoning.push_str(&tail_prose);
            }
        }
        let reasoning = std::mem::take(&mut self.ws.routes[idx as usize].current_step_reasoning);
        self.ws.routes[idx as usize].current_step_reasoning_chars = 0;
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
            self.ws.routes[idx as usize]
                .step_digests
                .push(format!("Step {step_index}: {digest}"));
        }
        self.ws.routes[idx as usize].active_external_tools = 0;

        let has_candidate = self.ws.routes[idx as usize].candidate.is_some();
        let can_continue = step_index + 1 < self.cfg.max_steps_per_route;
        let has_unread = !self.ws.routes[idx as usize].inbox.is_empty();
        if !can_continue {
            self.ws.routes[idx as usize].inbox.clear();
        }

        if has_unread && can_continue {
            let unread = self.ws.routes[idx as usize]
                .drain_inbox_formatted()
                .unwrap_or_default();
            let board = self.ws.format_board(idx, None);
            let candidate_instruction = self.candidate_instruction();
            self.ws.routes[idx as usize].step_index += 1;
            self.ws.routes[idx as usize].pending_continuation_note = Some(format!(
                "你的路线标识为 {}。\n{unread}\n\n当前各路近况：\n{board}\n请结合上述信息继续核查推导。{candidate_instruction}",
                idx.as_str()
            ));
            self.ws.routes[idx as usize].phase = RoutePhase::ReadyToContinue;
        } else if has_candidate && self.cfg.communication_mode != CommunicationMode::Draft {
            self.ws.routes[idx as usize].phase = RoutePhase::CandidateSubmitted;
            self.ws.routes[idx as usize].waiting_since_ms = None;
        } else if !trimmed_text.is_empty() {
            self.ws.routes[idx as usize].candidate = Some(CandidateAnswer {
                answer: trimmed_text.clone(),
                evidence: String::new(),
                confidence: "medium".to_owned(),
            });
            if self.ws.board[idx as usize].is_none() {
                self.ws.board[idx as usize] = Some(BoardEntry {
                    text: truncate_chars(&trimmed_text, 180),
                });
            }
            self.ws.routes[idx as usize].phase = RoutePhase::CandidateSubmitted;
            self.ws.routes[idx as usize].waiting_since_ms = None;
        } else if can_continue && !self.ws.routes[idx as usize].sent_targets.is_empty() {
            self.ws.routes[idx as usize].phase = RoutePhase::WaitingForPeers;
            self.ws.routes[idx as usize].waiting_since_ms = Some(now_ms);
        } else if can_continue {
            let candidate_instruction = self.candidate_instruction();
            self.ws.routes[idx as usize].step_index += 1;
            self.ws.routes[idx as usize].pending_continuation_note = Some(format!(
                "你的路线标识为 {}。请继续完成推导。{candidate_instruction}",
                idx.as_str()
            ));
            self.ws.routes[idx as usize].phase = RoutePhase::ReadyToContinue;
        } else {
            self.ws.routes[idx as usize].phase = RoutePhase::CandidateSubmitted;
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
        let Some(failed_idx) = RouteIndex::parse(&route_id) else {
            return Vec::new();
        };
        if self.ws.routes[failed_idx as usize].phase != RoutePhase::RunningStep
            || self.ws.routes[failed_idx as usize].step_index != step_index
        {
            return Vec::new();
        }

        let _ = self.ws.routes[failed_idx as usize].scanner.finish_step();
        self.ws.routes[failed_idx as usize].phase = RoutePhase::Failed;
        self.ws.routes[failed_idx as usize].last_error = Some(error_message);
        self.ws.routes[failed_idx as usize].inbox.clear();
        self.ws.routes[failed_idx as usize].current_step_reasoning.clear();
        self.ws.routes[failed_idx as usize].current_step_reasoning_chars = 0;
        self.ws.routes[failed_idx as usize].active_external_tools = 0;

        let mut actions = Vec::new();
        if self.cfg.communication_enabled {
            let notice = format!(
                "路线 {} 因连接异常已离线，无需等待其回复，请基于现有依据独立核验。",
                failed_idx.as_str()
            );
            for peer in RouteIndex::ALL {
                if peer == failed_idx {
                    continue;
                }
                if self.ws.routes[peer as usize].sent_targets.contains(&failed_idx) {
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
        let Some(summary) = self.active_summary.take_if(|summary| summary.seq == summary_seq) else {
            return SummaryPublication::default();
        };
        if summary.interaction_kind.is_none() {
            self.last_progress_summary_at_ms = Some(now_ms);
        }

        let normalized = normalize_summary_section(&raw_summary_markdown);
        if normalized.is_empty() {
            return SummaryPublication {
                markdown: None,
                unavailable_interaction_kind: summary.interaction_kind.map(|kind| kind.label().to_owned()),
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
        }
    }

    fn candidate_instruction(&self) -> &'static str {
        if self.cfg.communication_mode == CommunicationMode::Draft {
            "完成核查后，在草稿正文中写出候选结论与关键依据。"
        } else {
            "完成核查后，调用 `submit_candidate` 提交候选结论与关键依据。"
        }
    }

    fn tool_communication_route(&self, route_id: &str, step_index: u32) -> Option<RouteIndex> {
        let sender = RouteIndex::parse(route_id)?;
        let route = &self.ws.routes[sender as usize];
        (self.cfg.communication_enabled
            && self.cfg.communication_mode == CommunicationMode::Tools
            && self.stage == TurnStage::Exploring
            && route.phase == RoutePhase::RunningStep
            && route.step_index == step_index).then_some(sender)
    }

    fn record_status(&mut self, sender: RouteIndex, text: String) {
        self.ws.summary_window.milestones.push(truncate_chars(&text, 220));
        self.ws.board[sender as usize] = Some(BoardEntry { text });
    }

    fn record_peer_send(
        &mut self,
        sender: RouteIndex,
        targets: &[RouteIndex],
        kind: MessageKind,
        body: String,
        now_ms: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        for &target in targets {
            if !self.ws.routes[sender as usize].sent_targets.contains(&target) {
                self.ws.routes[sender as usize].sent_targets.push(target);
            }
            self.deliver_peer_message(Some(sender), target, kind, body.clone(), now_ms, actions);
        }
        let body = truncate_chars(&body, 280);
        let recipients = targets.iter().map(|target| target.as_str()).collect::<Vec<_>>().join(",");
        self.ws.interaction_log.push(format!("{} -> {recipients}: [{}] {body}", sender.as_str(), kind.label()));
        self.pending_interactions.push_back(PendingInteraction { kind, body, observed_at_ms: now_ms });
    }

    fn deliver_peer_message(
        &mut self,
        from: Option<RouteIndex>,
        to: RouteIndex,
        kind: MessageKind,
        body: String,
        now_ms: f64,
        actions: &mut Vec<CoordinatorAction>,
    ) {
        let route = &mut self.ws.routes[to as usize];
        let can_continue = route.step_index + 1 < self.cfg.max_steps_per_route;
        if route.phase == RoutePhase::Failed
            || (route.phase == RoutePhase::CandidateSubmitted && (!can_continue || kind == MessageKind::SystemNotice))
        {
            return;
        }
        route.inbox.push_back(PeerMessage { from, kind, body });
        let candidate_instruction = self.candidate_instruction();

        match self.ws.routes[to as usize].phase {
            RoutePhase::RunningStep => {
                // Soft-preempt a long pure-reasoning step when a counterexample arrives.
                let elapsed = now_ms - self.ws.routes[to as usize].step_started_at_ms;
                let chars = self.ws.routes[to as usize].current_step_reasoning_chars;
                let no_external_tools = self.ws.routes[to as usize].active_external_tools == 0;
                if kind == MessageKind::Counterexample
                    && can_continue
                    && no_external_tools
                    && elapsed >= self.cfg.preempt_after_ms
                    && chars >= self.cfg.preempt_min_chars
                {
                    let aborted_step = self.ws.routes[to as usize].step_index;
                    let _ = self.ws.routes[to as usize].scanner.finish_step();
                    self.ws.routes[to as usize].current_step_reasoning_chars = 0;
                    let partial = truncate_chars(
                        &std::mem::take(&mut self.ws.routes[to as usize].current_step_reasoning),
                        1_600,
                    );
                    let unread = self.ws.routes[to as usize]
                        .drain_inbox_formatted()
                        .unwrap_or_default();
                    let board = self.ws.format_board(to, None);
                    self.ws.routes[to as usize].step_digests.push(format!(
                        "Step {aborted_step} (阶段草稿): {}",
                        truncate_chars(&partial, 500)
                    ));
                    self.ws.routes[to as usize].step_index += 1;
                    self.ws.routes[to as usize].pending_continuation_note = Some(format!(
                        "你的路线标识为 {}。\n你刚才推演到中途的阶段草稿如下：\n<draft>\n{partial}\n</draft>\n\n此时收到紧急同伴消息：\n{unread}\n\n当前各路近况：\n{board}\n请核查反例或证据，修正推导。{candidate_instruction}",
                        to.as_str()
                    ));
                    self.ws.routes[to as usize].phase = RoutePhase::ReadyToContinue;
                    actions.push(CoordinatorAction {
                        kind: "abort_step".to_owned(),
                        route_id: Some(to.as_str().to_owned()),
                        step_index: Some(aborted_step),
                        summary_seq: None,
                        prompt: None,
                        reason: Some("counterexample_preempt".to_owned()),
                    });
                }
            }
            RoutePhase::WaitingForPeers => {
                if can_continue {
                    let unread = self.ws.routes[to as usize]
                        .drain_inbox_formatted()
                        .unwrap_or_default();
                    let board = self.ws.format_board(to, None);
                    self.ws.routes[to as usize].step_index += 1;
                    self.ws.routes[to as usize].waiting_since_ms = None;
                    self.ws.routes[to as usize].pending_continuation_note = Some(format!(
                        "你的路线标识为 {}。\n{unread}\n\n当前各路近况：\n{board}\n请结合新消息继续推导。{candidate_instruction}",
                        to.as_str()
                    ));
                    self.ws.routes[to as usize].phase = RoutePhase::ReadyToContinue;
                }
            }
            RoutePhase::CandidateSubmitted => {
                if kind != MessageKind::SystemNotice {
                    let unread = self.ws.routes[to as usize]
                        .drain_inbox_formatted()
                        .unwrap_or_default();
                    let prev_answer = self.ws.routes[to as usize]
                        .candidate
                        .as_ref()
                        .map(|c| truncate_chars(&c.answer, 500))
                        .unwrap_or_default();
                    self.ws.routes[to as usize].step_index += 1;
                    self.ws.routes[to as usize].pending_continuation_note = Some(format!(
                        "你的路线标识为 {}。你此前提交的候选结论为：\n{prev_answer}\n\n同伴随后发来了新的核查消息：\n{unread}\n请核对当前结论并回应消息。{candidate_instruction}",
                        to.as_str()
                    ));
                    self.ws.routes[to as usize].phase = RoutePhase::ReadyToContinue;
                }
            }
            _ => {}
        }
    }

    fn launch_ready_routes(&mut self, now_ms: f64, actions: &mut Vec<CoordinatorAction>) {
        for idx in RouteIndex::ALL {
            let route = &mut self.ws.routes[idx as usize];
            match route.phase {
                RoutePhase::PendingStart => {
                    route.phase = RoutePhase::RunningStep;
                    route.step_started_at_ms = now_ms;
                    actions.push(CoordinatorAction {
                        kind: "start_step".to_owned(),
                        route_id: Some(idx.as_str().to_owned()),
                        step_index: Some(0),
                        summary_seq: None,
                        prompt: None,
                        reason: None,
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
            let board = self.ws.format_board(target, None);
            let candidate_instruction = self.candidate_instruction();
            let route = &mut self.ws.routes[target as usize];
            if route.step_index + 1 < self.cfg.max_steps_per_route {
                let unread = route.drain_inbox_formatted().unwrap_or_default();
                route.step_index += 1;
                route.waiting_since_ms = None;
                route.pending_continuation_note = Some(format!(
                    "你的路线标识为 {}。当前同伴也在等待进一步结论，请结合现有材料独立完成核验。{candidate_instruction}\n{}\n当前各路近况：\n{board}",
                    target.as_str(),
                    unread
                ));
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

        let submitted: Vec<&CandidateAnswer> = self
            .ws
            .routes
            .iter()
            .filter(|r| r.phase == RoutePhase::CandidateSubmitted)
            .filter_map(|r| r.candidate.as_ref())
            .collect();
        if submitted.len() >= 3 {
            let mut counts = std::collections::HashMap::<String, usize>::new();
            for cand in submitted {
                let key = normalize_consensus_key(&cand.answer);
                if !key.is_empty() {
                    *counts.entry(key).or_insert(0) += 1;
                }
            }
            if counts.values().any(|&c| c >= 3) {
                return true;
            }
        }
        false
    }

    fn abort_running_routes(&mut self, actions: &mut Vec<CoordinatorAction>, reason: &str) {
        for idx in RouteIndex::ALL {
            let route = &mut self.ws.routes[idx as usize];
            if route.phase == RoutePhase::RunningStep {
                let _ = route.scanner.finish_step();
                route.current_step_reasoning_chars = 0;
                let partial = truncate_chars(
                    &std::mem::take(&mut route.current_step_reasoning),
                    800,
                );
                if !partial.is_empty() {
                    route
                        .step_digests
                        .push(format!("Step {} (收尾摘录): {partial}", route.step_index));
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
                });
            } else if matches!(
                route.phase,
                RoutePhase::PendingStart | RoutePhase::ReadyToContinue | RoutePhase::WaitingForPeers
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
        let tool_due = self.ws.summary_window.first_tool_at_ms.is_some_and(|event_at| {
            now_ms - event_at >= self.cfg.interaction_debounce_ms
        });
        tool_due || match self.last_progress_summary_at_ms {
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

        let (material, interaction_kind) = if let Some(event) = interaction {
            (format!("请聚焦这一次核查交流，概括其具体问题或依据：\n[{}] {}", event.kind.label(), event.body), Some(event.kind))
        } else if progress_due {
            let window = std::mem::take(&mut self.ws.summary_window);
            (format_progress_material(&window), None)
        } else {
            return None;
        };

        let seq = self.next_summary_seq;
        self.next_summary_seq += 1;
        self.active_summary = Some(ActiveSummary { seq, interaction_kind });
        Some(CoordinatorAction {
            kind: "run_summary".to_owned(),
            route_id: None,
            step_index: None,
            summary_seq: Some(seq),
            prompt: Some(self.format_summary_prompt(material)),
            reason: None,
        })
    }

    fn format_summary_prompt(&self, material: String) -> String {
        let mut sections = Vec::new();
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
            "请站在单一思考者的视角，用与“用户问题”相同的语言，仅输出一节思考摘要。严格遵守以下格式：\n**简短主题标题（不超过16字，禁用井号#）**\n\n2至4句自然段。若有具体数值、反例或关键条件核对结果则直接写出；若仍处于推演铺陈阶段，可自然概括当前正在梳理的约束、试探的方向或评估的路径。绝对不要提及“路线A/B/C/D”、“同伴”、“收件箱”、“工具调用”等后台词汇。".to_owned(),
        );
        sections.join("\n\n")
    }

    fn build_synthesis_prompt(&self) -> String {
        let mut parts = Vec::new();
        parts.push("以下是针对当前用户问题的多路并行深度探索、交叉核验与验算汇总（仅供你在后台综合裁决，向用户作答时请直接给出清晰、严谨、完整的最终答复，不要提及路线编号或后台协作机制）：".to_owned());

        for idx in RouteIndex::ALL {
            let r = &self.ws.routes[idx as usize];
            if let Some(cand) = &r.candidate {
                let mut block = format!(
                    "【探索分支 {} · 置信度 {}】\n候选结论：{}\n",
                    idx.as_str(),
                    cand.confidence,
                    cand.answer
                );
                if !cand.evidence.is_empty() {
                    block.push_str(&format!("关键依据：{}\n", cand.evidence));
                }
                parts.push(block);
            } else if !r.step_digests.is_empty() {
                parts.push(format!(
                    "【探索分支 {} · 阶段推演】\n{}",
                    idx.as_str(),
                    r.step_digests.join("\n")
                ));
            }
        }

        if !self.ws.interaction_log.is_empty() {
            parts.push(format!(
                "【分支间反例与条件核查记录】\n- {}",
                self.ws.interaction_log.join("\n- ")
            ));
        }

        if !self.ws.scratchpad.is_empty() {
            let items: Vec<String> = self
                .ws
                .scratchpad
                .iter()
                .map(|s| {
                    format!(
                        "[{} · {}({})] {}",
                        s.short_id,
                        s.tool_name,
                        s.args_preview,
                        truncate_chars(&s.output, 600)
                    )
                })
                .collect();
            parts.push(format!("【后台验算记录】\n{}", items.join("\n")));
        }

        parts.push(
            "请仔细甄别上述各分支结论与反例核查记录（若某分支给出了经核实成立的反例或隐含边界条件，优先采纳经严格验证的事实，切勿简单按票数盲从漏判边界的分支），直接向用户输出最终回答。".to_owned(),
        );
        parts.join("\n\n")
    }
}

fn is_deduplicable_tool(tool_name: &str) -> bool {
    !tool_name.contains("automation")
        && !tool_name.contains("browser")
        && !tool_name.contains("computer")
        && tool_name != "generate_image"
}

fn format_progress_material(window: &SummaryWindow) -> String {
    let mut sections = Vec::new();
    if !window.milestones.is_empty() {
        sections.push(format!("本阶段进展：\n- {}", window.milestones.join("\n- ")));
    }
    if !window.tool_events.is_empty() {
        sections.push(format!("本阶段后台验算结果：\n- {}", window.tool_events.join("\n- ")));
    }
    let excerpts: Vec<_> = window.route_excerpts.iter()
        .map(|excerpt| excerpt.trim())
        .filter(|excerpt| !excerpt.is_empty())
        .map(|excerpt| format!("[探索片段] {}", truncate_chars(excerpt, 450)))
        .collect();
    if !excerpts.is_empty() {
        sections.push(format!("本阶段后台推演摘录：\n{}", excerpts.join("\n")));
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
            user_question: "设 a+b+c=3，判断 (ab)^(4/3)+(bc)^(4/3)+(ca)^(4/3) >= 3 是否恒成立".to_owned(),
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
        }
    }

    #[test]
    fn parses_inline_tags_across_arbitrary_chunk_boundaries() {
        let mut scanner = crate::scanner::InlineTagScanner::default();
        let first = scanner.push(RouteIndex::B, "先看边界 a<中文参数 <sta");
        assert!(first.signals.is_empty());
        assert_eq!(first.prose, "先看边界 a<中文参数 ");
        let s1 = scanner.push(RouteIndex::B, "tus>测试含负实数情形</status> 继续算 <send to=\"A");
        assert_eq!(s1.prose, " 继续算 ");
        assert_eq!(
            s1.signals,
            vec![InlineSignal::Status {
                text: "测试含负实数情形".to_owned()
            }]
        );
        let s2 = scanner.push(
            RouteIndex::B,
            "\" kind=\"counterexample\">取 (3,1,-1) 首项超 3</send> 后面继续想",
        );
        assert_eq!(s2.prose, " 后面继续想");
        assert_eq!(
            s2.signals,
            vec![InlineSignal::Send {
                targets: vec![RouteIndex::A],
                kind: MessageKind::Counterexample,
                body: "取 (3,1,-1) 首项超 3".to_owned(),
            }]
        );
    }

    #[test]
    fn launches_four_routes_with_identical_initial_state_and_preempts_on_counterexample() {
        let mut coord = ProCoordinator::new(test_config());
        let prompt_a = coord.shared_system_prompt();
        let prompt_b = coord.shared_system_prompt();
        assert_eq!(prompt_a, prompt_b);

        let initial = coord.poll_next_actions(0.0);
        assert_eq!(initial.len(), 4);
        assert!(initial.iter().all(|a| a.kind == "start_step" && a.step_index == Some(0) && a.prompt.is_none()));

        // Route A streams a long pure reasoning block for 13 seconds (> 12s & >= 100 chars).
        let long_thought = "<status>正面推导局部凸性</status>".to_owned() + &"推导细节".repeat(40);
        let _ = coord.push_reasoning_batch("A".to_owned(), 0, long_thought, 4_000.0);

        // Route B reads board via check_peers, then emits an inline counterexample to A without stopping B!
        let check = coord.resolve_tool_call("B".to_owned(), 0, "check_peers".to_owned(), "{}".to_owned());
        assert_eq!(check.kind, "immediate");
        assert!(check.output.unwrap().contains("正面推导局部凸性"));

        let b_actions = coord.push_reasoning_batch(
            "B".to_owned(),
            0,
            "<send to=\"A\" kind=\"counterexample\">代入 (3,1,-1) 不成立</send> 我继续算别的".to_owned(),
            13_000.0,
        );

        // A's step 0 is soft-preempted and step 1 is immediately started with the counterexample!
        assert!(b_actions.iter().any(|a| a.kind == "abort_step" && a.route_id.as_deref() == Some("A") && a.step_index == Some(0)));
        let a_restart = b_actions
            .iter()
            .find(|a| a.kind == "start_step" && a.route_id.as_deref() == Some("A") && a.step_index == Some(1))
            .expect("A should restart on step 1");
        assert!(a_restart.prompt.as_ref().unwrap().contains("代入 (3,1,-1) 不成立"));
    }

    #[test]
    fn blocks_premature_candidate_submission_when_inbox_has_unread_messages() {
        let mut coord = ProCoordinator::new(test_config());
        let _ = coord.poll_next_actions(0.0);

        // B sends a question to C while C is still on step 0 (short duration, no preemption).
        let _ = coord.push_reasoning_batch(
            "B".to_owned(),
            0,
            "<send to=\"C\" kind=\"question\">负底数的 4/3 次幂按实立方根解释吗？</send>".to_owned(),
            2_000.0,
        );

        // C tries to submit_candidate without having checked inbox -> blocked and handed unread mail!
        let res = coord.resolve_tool_call(
            "C".to_owned(),
            0,
            "submit_candidate".to_owned(),
            r#"{"answer":"恒成立","evidence":"均值不等式"}"#.to_owned(),
        );
        assert_eq!(res.kind, "immediate");
        assert!(res.output.as_ref().unwrap().contains("暂缓结案"));
        assert!(res.output.unwrap().contains("实立方根"));
    }

    #[test]
    fn deduplicates_and_shares_python_tool_outputs_across_routes() {
        let mut coord = ProCoordinator::new(test_config());
        let _ = coord.poll_next_actions(0.0);

        let first = coord.resolve_tool_call(
            "B".to_owned(),
            0,
            "mcp__python__python_execute".to_owned(),
            r#"{"code":"print((3*1)**(4/3))"}"#.to_owned(),
        );
        assert_eq!(first.kind, "execute");
        let key = first.dedup_key.unwrap();

        let second = coord.resolve_tool_call(
            "D".to_owned(),
            0,
            "mcp__python__python_execute".to_owned(),
            r#"{"code":"print((3*1)**(4/3))"}"#.to_owned(),
        );
        assert_eq!(second.kind, "inflight");

        let formatted = coord.complete_external_tool(
            "B".to_owned(),
            key,
            "mcp__python__python_execute".to_owned(),
            "print((3*1)**(4/3))".to_owned(),
            "4.3267487".to_owned(),
            false,
            2_500.0,
        );
        assert!(formatted.contains("[py#1]"));

        // Any subsequent route sees py#1 on check_peers or cached call.
        let peer_view = coord.resolve_tool_call("A".to_owned(), 0, "check_peers".to_owned(), "{}".to_owned());
        assert!(peer_view.output.unwrap().contains("py#1"));
    }

    #[test]
    fn normalizes_summary_sections_without_markdown_headings_and_handles_single_route_failure() {
        let mut coord = ProCoordinator::new(test_config());
        let _ = coord.poll_next_actions(0.0);
        let _ = coord.push_reasoning_batch("D".to_owned(), 0, "代入 a=b=c=1 得左式为 3".to_owned(), 3_000.0);

        let summary_actions = coord.poll_next_actions(6_500.0);
        let run_sum = summary_actions.iter().find(|a| a.kind == "run_summary").unwrap();
        let out1 = coord.complete_summary(
            run_sum.summary_seq.unwrap(),
            "### 等号有一个清楚的检验点\n代入 a=b=c=1 时三项皆为 1。".to_owned(),
            7_000.0,
        );
        assert_eq!(out1.markdown.as_deref(), Some("**等号有一个清楚的检验点**\n\n代入 a=b=c=1 时三项皆为 1。"));

        // Route C fails, while A, B, D complete -> degrades gracefully into synthesis!
        let _ = coord.fail_route_step("C".to_owned(), 0, "network reset".to_owned(), 8_000.0);
        let _ = coord.complete_route_step("A".to_owned(), 0, "不成立，取 (3,0,0)".to_owned(), 9_000.0);
        let _ = coord.complete_route_step("B".to_owned(), 0, "不成立，取 (3,1,-1)".to_owned(), 9_500.0);
        let final_actions = coord.complete_route_step("D".to_owned(), 0, "不成立，对称点局部非极小".to_owned(), 10_500.0);

        assert!(final_actions.iter().any(|a| a.kind == "start_synthesis"));
    }

    #[test]
    fn publishes_each_inline_send_separately_before_synthesis() {
        let mut config = test_config();
        config.first_summary_ms = Some(60_000.0);
        config.max_explore_ms = Some(3_600.0);
        let mut coord = ProCoordinator::new(config);
        coord.poll_next_actions(0.0);

        assert!(coord.push_reasoning_batch(
            "B".to_owned(),
            0,
            concat!(
                "<status>考察取等条件</status>",
                "<send to=\"A\" kind=\"counterexample\">代入 (3,0,0)</send>"
            )
            .to_owned(),
            1_000.0,
        ).is_empty());
        assert!(coord.push_reasoning_batch(
            "B".to_owned(),
            0,
            "<send to=\"D\" kind=\"question\">负数的分数幂如何定义？</send>".to_owned(),
            1_500.0,
        ).is_empty());
        for (route, expected) in [("A", "代入 (3,0,0)"), ("D", "负数的分数幂如何定义？")] {
            let inbox = coord.resolve_tool_call(
                route.to_owned(), 0, "check_peers".to_owned(), "{}".to_owned(),
            );
            assert!(inbox.output.unwrap().contains(expected));
        }

        let mut actions = coord.poll_next_actions(3_500.0);
        let first = actions.pop().unwrap();
        assert!(actions.is_empty());
        assert_eq!(first.kind, "run_summary");
        let prompt = first.prompt.unwrap();
        assert!(prompt.contains("代入 (3,0,0)"));
        assert!(!prompt.contains("负数的分数幂如何定义？"));
        assert!(!prompt.contains("考察取等条件"));

        let deadline = coord.poll_next_actions(3_600.0);
        assert!(deadline.iter().any(|action| action.kind == "abort_step"));
        assert!(deadline.iter().all(|action| action.kind != "start_synthesis"));

        let first_seq = first.summary_seq.unwrap();
        let published = coord.complete_summary(first_seq, "### 验证边界\n取边界值检验条件。".to_owned(), 3_700.0);
        assert_eq!(published.markdown.as_deref(), Some("**验证边界**\n\n取边界值检验条件。"));

        let actions = coord.poll_next_actions(3_700.0);
        let [second] = actions.as_slice() else { panic!("expected the second interaction alone") };
        assert_eq!(second.kind, "run_summary");
        let prompt = second.prompt.as_deref().unwrap();
        assert!(prompt.contains("负数的分数幂如何定义？"));
        assert!(!prompt.contains("代入 (3,0,0)"));

        let duplicate = coord.complete_summary(first_seq, "重复结果".to_owned(), 3_750.0);
        assert!(duplicate.markdown.is_none());
        assert!(coord.poll_next_actions(3_750.0).is_empty());

        let unavailable = coord.complete_summary(second.summary_seq.unwrap(), " \n".to_owned(), 3_800.0);
        assert_eq!(unavailable.unavailable_interaction_kind.as_deref(), Some("question"));
        assert!(unavailable.markdown.is_none());

        let actions = coord.poll_next_actions(3_800.0);
        let [progress] = actions.as_slice() else { panic!("expected the separate progress summary") };
        assert_eq!(progress.kind, "run_summary");
        let prompt = progress.prompt.as_deref().unwrap();
        assert!(prompt.contains("考察取等条件"));
        assert!(!prompt.contains("代入 (3,0,0)"));
        assert!(!prompt.contains("负数的分数幂如何定义？"));

        coord.complete_summary(progress.summary_seq.unwrap(), "### 取等条件\n开始核对约束。".to_owned(), 3_900.0);
        let actions = coord.poll_next_actions(3_900.0);
        let [synthesis] = actions.as_slice() else { panic!("expected synthesis after the summary queue drains") };
        assert_eq!(synthesis.kind, "start_synthesis");
    }

    #[test]
    fn generic_tool_messages_arrive_without_replaying_inline_tags() {
        let mut config = test_config();
        config.communication_mode = Some("tools".to_owned());
        config.interaction_debounce_ms = Some(0.0);
        let mut coord = ProCoordinator::new(config);
        coord.poll_next_actions(0.0);
        coord.update_peer_status("B".to_owned(), 0, "正在核对取等条件".to_owned());
        let actions = coord.push_reasoning_batch(
            "B".to_owned(), 0,
            "<send to=\"A\" kind=\"question\">准备检查边界</send>".to_owned(),
            10.0,
        );
        assert!(actions.is_empty());

        let result = coord.send_peer_message(
            "B".to_owned(), 0, "A".to_owned(), "counterexample".to_owned(),
            "代入 (3,0,0) 得零".to_owned(), 20.0,
        );
        let [summary] = result.actions.as_slice() else { panic!("expected one interaction summary") };
        assert_eq!(summary.kind, "run_summary");
        assert!(summary.prompt.as_deref().unwrap().contains("代入 (3,0,0) 得零"));
        let inbox = coord.resolve_tool_call("A".to_owned(), 0, "check_peers".to_owned(), "{}".to_owned()).output.unwrap();
        assert!(inbox.contains("正在核对取等条件"));
        assert!(inbox.contains("代入 (3,0,0) 得零"));
        assert!(!inbox.contains("准备检查边界"));
        coord.complete_summary(summary.summary_seq.unwrap(), "**边界核查**\n\n取边界条件得到反例。".to_owned(), 30.0);
        assert!(coord.poll_next_actions(40.0).is_empty());
    }

    #[test]
    fn generic_draft_routes_receive_replies_and_update_candidates_from_clean_text() {
        let mut config = test_config();
        config.communication_mode = Some("draft".to_owned());
        config.interaction_debounce_ms = Some(0.0);
        let mut coord = ProCoordinator::new(config);
        assert!(!coord.shared_system_prompt().contains("submit_candidate"));
        coord.poll_next_actions(0.0);

        let actions = coord.push_reasoning_batch(
            "B".to_owned(), 0, "<send to=\"A\" kind=\"question\">边界点的值是多少？</send>".to_owned(), 10.0,
        );
        let [question] = actions.as_slice() else { panic!("expected question summary") };
        assert_eq!(question.kind, "run_summary");
        let actions = coord.complete_route_step("B".to_owned(), 0, String::new(), 20.0);
        assert!(actions.is_empty());
        coord.complete_summary(question.summary_seq.unwrap(), "**核对边界点**".to_owned(), 30.0);

        let actions = coord.push_reasoning_batch(
            "A".to_owned(), 0, "<send to=\"B\" kind=\"evidence\">边界值为零</send>原命题有反例。".to_owned(), 40.0,
        );
        let continuation = actions.iter().find(|action| action.route_id.as_deref() == Some("B")).unwrap();
        assert_eq!(continuation.kind, "start_step");
        let prompt = continuation.prompt.as_deref().unwrap();
        assert!(prompt.contains("边界值为零"));
        assert!(!prompt.contains("submit_candidate"));
        let reply = actions.iter().find(|action| action.kind == "run_summary").unwrap();
        let prompt = reply.prompt.as_deref().unwrap();
        assert!(prompt.contains("边界值为零"));
        assert!(!prompt.contains("边界点的值是多少？"));

        coord.push_reasoning_batch("B".to_owned(), 1, "已核实边界值为零。".to_owned(), 50.0);
        coord.complete_route_step("B".to_owned(), 1, String::new(), 60.0);
        assert_eq!(coord.ws.routes[RouteIndex::B as usize].candidate.as_ref().unwrap().answer, "已核实边界值为零。");
    }

    #[test]
    fn scanner_preserves_unclosed_tag_mentions_and_flushes_draft_tail() {
        let mut scanner = crate::scanner::InlineTagScanner::default();
        // Model mentions <send> in prose without closing it, then later emits a real <send>.
        let out = scanner.push(
            RouteIndex::A,
            "我可以按需使用 <send> 标签同步结论，下面继续算。<send reply_to=\"D\" to=\"B\" kind=\"evidence\">边界成立</send> 末尾<st",
        );
        assert!(out.prose.contains("我可以按需使用 <send> 标签同步结论，下面继续算。"));
        assert_eq!(
            out.signals,
            vec![InlineSignal::Send {
                targets: vec![RouteIndex::B],
                kind: MessageKind::Evidence,
                body: "边界成立".to_owned(),
            }]
        );
        assert_eq!(scanner.finish_step(), "<st");
    }

    #[test]
    fn stale_step_failure_and_parallel_tool_completion_do_not_corrupt_active_route() {
        let mut coord = ProCoordinator::new(test_config());
        coord.poll_next_actions(0.0);

        // Route A starts two parallel tools; completing one must NOT drop active_external_tools to 0.
        let t1 = coord.resolve_tool_call("A".to_owned(), 0, "web_search".to_owned(), r#"{"q":"1"}"#.to_owned());
        let _t2 = coord.resolve_tool_call("A".to_owned(), 0, "web_search".to_owned(), r#"{"q":"2"}"#.to_owned());
        assert_eq!(coord.ws.routes[RouteIndex::A as usize].active_external_tools, 2);
        coord.complete_external_tool(
            "A".to_owned(),
            t1.dedup_key.unwrap(),
            "web_search".to_owned(),
            "1".to_owned(),
            "ok".to_owned(),
            false,
            1_000.0,
        );
        let _ = coord.drain_route_inbox_appendix("A".to_owned());
        assert_eq!(coord.ws.routes[RouteIndex::A as usize].active_external_tools, 1);

        // Soft-preempt B onto step 1; a late failure from B step 0 must not mark B Failed.
        let _ = coord.push_reasoning_batch("B".to_owned(), 0, "推导细节".repeat(40), 4_000.0);
        let _ = coord.push_reasoning_batch(
            "C".to_owned(),
            0,
            "<send to=\"B\" kind=\"counterexample\">反例 (3,1,-1)</send>".to_owned(),
            13_000.0,
        );
        assert_eq!(coord.ws.routes[RouteIndex::B as usize].step_index, 1);
        assert_eq!(coord.ws.routes[RouteIndex::B as usize].phase, RoutePhase::RunningStep);

        let stale = coord.fail_route_step("B".to_owned(), 0, "aborted socket".to_owned(), 13_100.0);
        assert!(stale.is_empty());
        assert_eq!(coord.ws.routes[RouteIndex::B as usize].phase, RoutePhase::RunningStep);
    }
}
