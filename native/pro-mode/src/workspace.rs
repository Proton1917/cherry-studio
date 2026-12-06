use std::collections::{HashMap, VecDeque};

use crate::scanner::{InlineTagScanner, MessageKind, RouteIndex};

#[derive(Clone, Debug)]
pub struct BoardEntry {
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct PeerMessage {
    pub from: Option<RouteIndex>,
    pub kind: MessageKind,
    pub body: String,
}

#[derive(Clone, Debug)]
pub struct CandidateAnswer {
    pub answer: String,
    pub evidence: String,
    pub confidence: String,
}

#[derive(Clone, Debug)]
pub struct ScratchpadEntry {
    pub short_id: String,
    pub route: RouteIndex,
    pub tool_name: String,
    pub args_preview: String,
    pub output: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RoutePhase {
    PendingStart,
    RunningStep,
    ReadyToContinue,
    WaitingForPeers,
    CandidateSubmitted,
    Failed,
}

pub struct RouteState {
    pub route: RouteIndex,
    pub phase: RoutePhase,
    pub step_index: u32,
    pub step_started_at_ms: f64,
    pub current_step_reasoning: String,
    pub current_step_reasoning_chars: usize,
    pub total_reasoning_chars: usize,
    pub active_external_tools: u32,
    pub scanner: InlineTagScanner,
    pub inbox: VecDeque<PeerMessage>,
    pub pending_continuation_note: Option<String>,
    pub step_digests: Vec<String>,
    pub candidate: Option<CandidateAnswer>,
    pub last_error: Option<String>,
    pub waiting_since_ms: Option<f64>,
    pub sent_targets: Vec<RouteIndex>,
}

impl RouteState {
    pub fn new(route: RouteIndex) -> Self {
        Self {
            route,
            phase: RoutePhase::PendingStart,
            step_index: 0,
            step_started_at_ms: 0.0,
            current_step_reasoning: String::new(),
            current_step_reasoning_chars: 0,
            total_reasoning_chars: 0,
            active_external_tools: 0,
            scanner: InlineTagScanner::default(),
            inbox: VecDeque::new(),
            pending_continuation_note: None,
            step_digests: Vec::new(),
            candidate: None,
            last_error: None,
            waiting_since_ms: None,
            sent_targets: Vec::new(),
        }
    }

    pub fn has_unread_counterexample(&self) -> bool {
        self.inbox
            .iter()
            .any(|msg| msg.kind == MessageKind::Counterexample)
    }

    pub fn drain_inbox_formatted(&mut self) -> Option<String> {
        if self.inbox.is_empty() {
            return None;
        }
        let mut lines = Vec::with_capacity(self.inbox.len() + 1);
        lines.push("同伴发来的新消息：".to_owned());
        while let Some(msg) = self.inbox.pop_front() {
            let sender = msg.from.map_or("系统", RouteIndex::as_str);
            lines.push(format!(
                "- [来自 {} · {}] {}",
                sender,
                msg.kind.label(),
                msg.body
            ));
        }
        Some(lines.join("\n"))
    }
}

pub enum ToolDedupSlot {
    Inflight,
    Completed { short_id: String, output: String },
}

#[derive(Default)]
pub struct SummaryWindow {
    pub route_excerpts: [String; 4],
    pub milestones: Vec<String>,
    pub tool_events: Vec<String>,
    pub first_tool_at_ms: Option<f64>,
}

impl SummaryWindow {
    pub fn record_reasoning(&mut self, route: RouteIndex, delta: &str) {
        let trimmed = delta.trim();
        if trimmed.is_empty() {
            return;
        }
        let slot = &mut self.route_excerpts[route as usize];
        slot.push_str(delta);
        // Keep only the latest ~700-900 chars per route in-place without reallocating Vec<char>.
        let total_chars = slot.chars().count();
        if total_chars > 900 {
            let drop_chars = total_chars - 700;
            if let Some((cut_byte, _)) = slot.char_indices().nth(drop_chars) {
                slot.drain(..cut_byte);
            }
        }
    }

    pub fn has_material(&self) -> bool {
        self.route_excerpts.iter().any(|excerpt| !excerpt.is_empty())
            || !self.milestones.is_empty()
            || !self.tool_events.is_empty()
    }
}

pub struct Workspace {
    pub routes: [RouteState; 4],
    pub board: [Option<BoardEntry>; 4],
    pub scratchpad: Vec<ScratchpadEntry>,
    pub tool_dedup: HashMap<String, ToolDedupSlot>,
    pub python_seq: u32,
    pub tool_seq: u32,
    pub interaction_log: Vec<String>,
    pub summary_window: SummaryWindow,
    pub published_titles: Vec<String>,
}

impl Workspace {
    pub fn new() -> Self {
        Self {
            routes: [
                RouteState::new(RouteIndex::A),
                RouteState::new(RouteIndex::B),
                RouteState::new(RouteIndex::C),
                RouteState::new(RouteIndex::D),
            ],
            board: [None, None, None, None],
            scratchpad: Vec::new(),
            tool_dedup: HashMap::new(),
            python_seq: 0,
            tool_seq: 0,
            interaction_log: Vec::new(),
            summary_window: SummaryWindow::default(),
            published_titles: Vec::new(),
        }
    }

    pub fn format_board(&self, viewer: RouteIndex, filter: Option<RouteIndex>) -> String {
        let mut lines = Vec::new();
        for idx in RouteIndex::ALL {
            if let Some(target) = filter
                && idx != target
            {
                continue;
            }
            let marker = if idx == viewer { " (本路)" } else { "" };
            match &self.board[idx as usize] {
                Some(entry) => lines.push(format!("- 路线 {}{}: {}", idx.as_str(), marker, entry.text)),
                None => lines.push(format!("- 路线 {}{}: 正在独立推演，暂未登记方向", idx.as_str(), marker)),
            }
        }
        if !self.scratchpad.is_empty() {
            lines.push("共享验算记录：".to_owned());
            for item in self.scratchpad.iter().rev().take(6).rev() {
                let preview = truncate_chars(&item.output, 280);
                lines.push(format!(
                    "- [{} · 路线 {} · {}({})] {}",
                    item.short_id,
                    item.route.as_str(),
                    item.tool_name,
                    item.args_preview,
                    preview
                ));
            }
        }
        lines.join("\n")
    }
}

pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}
