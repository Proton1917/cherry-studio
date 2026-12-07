use std::collections::HashMap;

use serde::Deserialize;

use crate::sse::SseFrame;
use crate::{push_coalesced, StreamEvent};

#[derive(Deserialize)]
struct OpenAiChunk {
    #[serde(default)]
    choices: Vec<OpenAiChoice>,
    #[serde(default)]
    usage: Option<OpenAiUsage>,
    #[serde(default)]
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct OpenAiChoice {
    #[serde(default)]
    delta: Option<OpenAiDelta>,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct OpenAiDelta {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    reasoning: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<OpenAiToolCallDelta>>,
}

#[derive(Deserialize)]
struct OpenAiToolCallDelta {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<OpenAiFunctionDelta>,
}

#[derive(Deserialize)]
struct OpenAiFunctionDelta {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

#[derive(Deserialize)]
struct OpenAiUsage {
    #[serde(default)]
    prompt_tokens: Option<u32>,
    #[serde(default)]
    completion_tokens: Option<u32>,
    #[serde(default)]
    prompt_tokens_details: Option<OpenAiPromptTokensDetails>,
    #[serde(default)]
    completion_tokens_details: Option<OpenAiCompletionTokensDetails>,
}

#[derive(Deserialize)]
struct OpenAiPromptTokensDetails {
    #[serde(default)]
    cached_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct OpenAiCompletionTokensDetails {
    #[serde(default)]
    reasoning_tokens: Option<u32>,
}

struct ActiveToolCall {
    id: String,
    name: String,
    started: bool,
}

#[derive(Default)]
pub struct OpenAiNormalizer {
    tool_calls: HashMap<usize, ActiveToolCall>,
    finish_reason: Option<String>,
    usage: Option<StreamEvent>,
    finished: bool,
    /// xAI reports reasoning_tokens separately from completion_tokens, unlike OpenAI.
    xai_separate_reasoning_tokens: bool,
}

impl OpenAiNormalizer {
    pub fn new_xai() -> Self {
        Self {
            xai_separate_reasoning_tokens: true,
            ..Self::default()
        }
    }
}

fn map_finish_reason(raw: &str) -> &'static str {
    match raw {
        "stop" => "stop",
        "length" => "length",
        "tool_calls" | "function_call" => "tool-calls",
        "content_filter" => "content-filter",
        _ => "other",
    }
}

impl OpenAiNormalizer {
    pub fn process_frame(&mut self, frame: &SseFrame, out: &mut Vec<StreamEvent>) {
        if self.finished {
            return;
        }
        let data = frame.data.trim();
        if data.is_empty() {
            return;
        }
        if data == "[DONE]" {
            self.emit_finish(out);
            return;
        }

        let chunk: OpenAiChunk = match serde_json::from_str(data) {
            Ok(v) => v,
            Err(err) => {
                push_coalesced(out, StreamEvent::error(format!("Invalid OpenAI SSE JSON: {err}")));
                return;
            }
        };

        if let Some(err) = chunk.error {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| err.to_string());
            push_coalesced(out, StreamEvent::error(msg));
            return;
        }

        if let Some(usage) = chunk.usage {
            let reasoning_tokens = usage.completion_tokens_details.and_then(|d| d.reasoning_tokens);
            let output_tokens = match (usage.completion_tokens, reasoning_tokens, self.xai_separate_reasoning_tokens) {
                (Some(c), Some(r), true) => Some(c.saturating_add(r)),
                (c, _, _) => c,
            };
            self.usage = Some(StreamEvent::usage(
                usage.prompt_tokens,
                output_tokens,
                reasoning_tokens,
                usage.prompt_tokens_details.and_then(|d| d.cached_tokens),
                None,
            ));
        }

        if let Some(choice) = chunk.choices.into_iter().next() {
            if let Some(delta) = choice.delta {
                let reasoning = delta.reasoning_content.or(delta.reasoning);
                if let Some(r) = reasoning {
                    if !r.is_empty() {
                        push_coalesced(out, StreamEvent::reasoning_delta(r));
                    }
                }
                if let Some(text) = delta.content {
                    if !text.is_empty() {
                        push_coalesced(out, StreamEvent::text_delta(text));
                    }
                }
                if let Some(tool_calls) = delta.tool_calls {
                    for tc in tool_calls {
                        let entry = self.tool_calls.entry(tc.index).or_insert_with(|| ActiveToolCall {
                            id: String::new(),
                            name: String::new(),
                            started: false,
                        });
                        if let Some(id) = tc.id {
                            if !id.is_empty() {
                                entry.id = id;
                            }
                        }
                        if let Some(func) = tc.function {
                            if let Some(name) = func.name {
                                if !name.is_empty() {
                                    entry.name.push_str(&name);
                                }
                            }
                            if !entry.started && !entry.id.is_empty() && !entry.name.is_empty() {
                                entry.started = true;
                                push_coalesced(
                                    out,
                                    StreamEvent::tool_input_start(entry.id.clone(), entry.name.clone()),
                                );
                            }
                            if let Some(args) = func.arguments {
                                if !args.is_empty() && entry.started {
                                    push_coalesced(out, StreamEvent::tool_input_delta(entry.id.clone(), args));
                                }
                            }
                        }
                    }
                }
            }

            if let Some(reason) = choice.finish_reason {
                if !reason.is_empty() {
                    self.finish_reason = Some(map_finish_reason(&reason).to_string());
                }
            }
        }
    }

    pub fn finish(&mut self, out: &mut Vec<StreamEvent>) {
        if !self.finished {
            self.emit_finish(out);
        }
    }

    fn emit_finish(&mut self, out: &mut Vec<StreamEvent>) {
        self.finished = true;
        let mut indices: Vec<usize> = self.tool_calls.keys().copied().collect();
        indices.sort_unstable();
        for idx in indices {
            if let Some(tc) = self.tool_calls.remove(&idx) {
                if tc.started {
                    push_coalesced(out, StreamEvent::tool_input_end(tc.id));
                }
            }
        }
        if let Some(usage) = self.usage.take() {
            push_coalesced(out, usage);
        }
        let reason = self.finish_reason.take().unwrap_or_else(|| "other".to_string());
        push_coalesced(out, StreamEvent::finish(reason));
    }
}
