use std::collections::HashMap;

use serde::Deserialize;

use crate::sse::SseFrame;
use crate::{push_coalesced, StreamEvent};

#[derive(Deserialize)]
#[serde(tag = "type")]
enum ResponsesEvent {
    #[serde(rename = "response.output_text.delta")]
    OutputTextDelta { delta: String },
    #[serde(rename = "response.reasoning_summary_text.delta")]
    ReasoningSummaryTextDelta { delta: String },
    #[serde(rename = "response.reasoning_text.delta")]
    ReasoningTextDelta { delta: String },
    #[serde(rename = "response.output_item.added")]
    OutputItemAdded {
        output_index: usize,
        item: ResponsesOutputItem,
    },
    #[serde(rename = "response.function_call_arguments.delta")]
    FunctionCallArgumentsDelta { output_index: usize, delta: String },
    #[serde(rename = "response.output_item.done")]
    OutputItemDone {
        output_index: usize,
        item: ResponsesOutputItem,
    },
    #[serde(rename = "response.completed")]
    Completed { response: ResponsesCompletedBody },
    #[serde(rename = "response.incomplete")]
    Incomplete { response: ResponsesCompletedBody },
    #[serde(rename = "response.failed")]
    Failed { response: ResponsesFailedBody },
    #[serde(rename = "error")]
    Error {
        #[serde(default)]
        message: Option<String>,
        #[serde(default)]
        error: Option<serde_json::Value>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum ResponsesOutputItem {
    #[serde(rename = "function_call")]
    FunctionCall { call_id: String, name: String },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct ResponsesCompletedBody {
    #[serde(default)]
    incomplete_details: Option<IncompleteDetails>,
    #[serde(default)]
    usage: Option<ResponsesUsage>,
}

#[derive(Deserialize)]
struct IncompleteDetails {
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Deserialize)]
struct ResponsesFailedBody {
    #[serde(default)]
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ResponsesUsage {
    #[serde(default)]
    input_tokens: Option<u32>,
    #[serde(default)]
    output_tokens: Option<u32>,
    #[serde(default)]
    input_tokens_details: Option<ResponsesInputDetails>,
    #[serde(default)]
    output_tokens_details: Option<ResponsesOutputDetails>,
}

#[derive(Deserialize)]
struct ResponsesInputDetails {
    #[serde(default)]
    cached_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct ResponsesOutputDetails {
    #[serde(default)]
    reasoning_tokens: Option<u32>,
}

#[derive(Default)]
pub struct OpenAiResponsesNormalizer {
    active_tools: HashMap<usize, String>,
    saw_tool_call: bool,
    finished: bool,
}

fn map_incomplete_reason(reason: Option<&str>, saw_tool_call: bool) -> &'static str {
    match reason {
        Some("max_output_tokens") => "length",
        Some("content_filter") => "content-filter",
        _ => {
            if saw_tool_call {
                "tool-calls"
            } else {
                "stop"
            }
        }
    }
}

impl OpenAiResponsesNormalizer {
    pub fn process_frame(&mut self, frame: &SseFrame, out: &mut Vec<StreamEvent>) {
        if self.finished {
            return;
        }
        let data = frame.data.trim();
        if data.is_empty() || data == "[DONE]" {
            return;
        }

        let event: ResponsesEvent = match serde_json::from_str(data) {
            Ok(v) => v,
            Err(err) => {
                push_coalesced(out, StreamEvent::error(format!("Invalid Responses SSE JSON: {err}")));
                return;
            }
        };

        match event {
            ResponsesEvent::OutputTextDelta { delta } => {
                if !delta.is_empty() {
                    push_coalesced(out, StreamEvent::text_delta(delta));
                }
            }
            ResponsesEvent::ReasoningSummaryTextDelta { delta }
            | ResponsesEvent::ReasoningTextDelta { delta } => {
                if !delta.is_empty() {
                    push_coalesced(out, StreamEvent::reasoning_delta(delta));
                }
            }
            ResponsesEvent::OutputItemAdded { output_index, item } => {
                if let ResponsesOutputItem::FunctionCall { call_id, name } = item {
                    self.saw_tool_call = true;
                    self.active_tools.insert(output_index, call_id.clone());
                    push_coalesced(out, StreamEvent::tool_input_start(call_id, name));
                }
            }
            ResponsesEvent::FunctionCallArgumentsDelta { output_index, delta } => {
                if !delta.is_empty() {
                    if let Some(call_id) = self.active_tools.get(&output_index) {
                        push_coalesced(out, StreamEvent::tool_input_delta(call_id.clone(), delta));
                    }
                }
            }
            ResponsesEvent::OutputItemDone { output_index, item } => {
                if let ResponsesOutputItem::FunctionCall { .. } = item {
                    if let Some(call_id) = self.active_tools.remove(&output_index) {
                        push_coalesced(out, StreamEvent::tool_input_end(call_id));
                    }
                }
            }
            ResponsesEvent::Completed { response } | ResponsesEvent::Incomplete { response } => {
                self.close_open_tools(out);
                if let Some(u) = response.usage {
                    push_coalesced(
                        out,
                        StreamEvent::usage(
                            u.input_tokens,
                            u.output_tokens,
                            u.output_tokens_details.and_then(|d| d.reasoning_tokens),
                            u.input_tokens_details.and_then(|d| d.cached_tokens),
                            None,
                        ),
                    );
                }
                let reason = map_incomplete_reason(
                    response
                        .incomplete_details
                        .as_ref()
                        .and_then(|d| d.reason.as_deref()),
                    self.saw_tool_call,
                );
                self.finished = true;
                push_coalesced(out, StreamEvent::finish(reason.to_string()));
            }
            ResponsesEvent::Failed { response } => {
                let msg = response
                    .error
                    .as_ref()
                    .and_then(|e| e.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()))
                    .or_else(|| response.error.map(|e| e.to_string()))
                    .unwrap_or_else(|| "Response failed".to_string());
                push_coalesced(out, StreamEvent::error(msg));
            }
            ResponsesEvent::Error { message, error } => {
                let msg = message
                    .or_else(|| {
                        error
                            .as_ref()
                            .and_then(|e| e.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()))
                    })
                    .or_else(|| error.map(|e| e.to_string()))
                    .unwrap_or_else(|| "Stream error".to_string());
                push_coalesced(out, StreamEvent::error(msg));
            }
            ResponsesEvent::Other => {}
        }
    }

    pub fn finish(&mut self, out: &mut Vec<StreamEvent>) {
        if self.finished {
            return;
        }
        self.finished = true;
        self.close_open_tools(out);
        let reason = if self.saw_tool_call { "tool-calls" } else { "other" };
        push_coalesced(out, StreamEvent::finish(reason.to_string()));
    }

    fn close_open_tools(&mut self, out: &mut Vec<StreamEvent>) {
        let mut indices: Vec<usize> = self.active_tools.keys().copied().collect();
        indices.sort_unstable();
        for idx in indices {
            if let Some(call_id) = self.active_tools.remove(&idx) {
                push_coalesced(out, StreamEvent::tool_input_end(call_id));
            }
        }
    }
}
