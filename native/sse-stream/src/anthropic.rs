use std::collections::HashMap;

use serde::Deserialize;

use crate::sse::SseFrame;
use crate::{push_coalesced, StreamEvent};

#[derive(Deserialize)]
#[serde(tag = "type")]
enum AnthropicEvent {
    #[serde(rename = "message_start")]
    MessageStart { message: AnthropicMessageStart },
    #[serde(rename = "content_block_start")]
    ContentBlockStart {
        index: usize,
        content_block: AnthropicContentBlock,
    },
    #[serde(rename = "content_block_delta")]
    ContentBlockDelta {
        index: usize,
        delta: AnthropicBlockDelta,
    },
    #[serde(rename = "content_block_stop")]
    ContentBlockStop { index: usize },
    #[serde(rename = "message_delta")]
    MessageDelta {
        delta: AnthropicMessageDeltaBody,
        #[serde(default)]
        usage: Option<AnthropicDeltaUsage>,
    },
    #[serde(rename = "message_stop")]
    MessageStop {},
    #[serde(rename = "ping")]
    Ping {},
    #[serde(rename = "error")]
    Error { error: serde_json::Value },
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
struct AnthropicMessageStart {
    #[serde(default)]
    usage: Option<AnthropicStartUsage>,
}

#[derive(Deserialize)]
struct AnthropicStartUsage {
    #[serde(default)]
    input_tokens: Option<u32>,
    #[serde(default)]
    output_tokens: Option<u32>,
    #[serde(default)]
    cache_read_input_tokens: Option<u32>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct AnthropicDeltaUsage {
    #[serde(default)]
    output_tokens: Option<u32>,
    #[serde(default)]
    input_tokens: Option<u32>,
    #[serde(default)]
    cache_read_input_tokens: Option<u32>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct AnthropicMessageDeltaBody {
    #[serde(default)]
    stop_reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum AnthropicContentBlock {
    #[serde(rename = "text")]
    Text {
        #[serde(default)]
        text: String,
    },
    #[serde(rename = "thinking")]
    Thinking {
        #[serde(default)]
        thinking: String,
    },
    #[serde(rename = "redacted_thinking")]
    RedactedThinking {
        #[serde(default)]
        data: String,
    },
    #[serde(rename = "tool_use")]
    ToolUse { id: String, name: String },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum AnthropicBlockDelta {
    #[serde(rename = "text_delta")]
    TextDelta { text: String },
    #[serde(rename = "thinking_delta")]
    ThinkingDelta { thinking: String },
    #[serde(rename = "signature_delta")]
    SignatureDelta { signature: String },
    #[serde(rename = "input_json_delta")]
    InputJsonDelta { partial_json: String },
    #[serde(other)]
    Other,
}

enum ActiveBlock {
    Text,
    Thinking,
    ToolUse { id: String },
}

#[derive(Default)]
pub struct AnthropicNormalizer {
    blocks: HashMap<usize, ActiveBlock>,
    input_tokens: Option<u32>,
    output_tokens: Option<u32>,
    cache_read_tokens: Option<u32>,
    cache_write_tokens: Option<u32>,
    finish_reason: Option<String>,
    finished: bool,
}

fn map_stop_reason(raw: &str) -> &'static str {
    match raw {
        "end_turn" | "stop_sequence" => "stop",
        "max_tokens" => "length",
        "tool_use" => "tool-calls",
        _ => "other",
    }
}

impl AnthropicNormalizer {
    pub fn process_frame(&mut self, frame: &SseFrame, out: &mut Vec<StreamEvent>) {
        if self.finished {
            return;
        }
        let data = frame.data.trim();
        if data.is_empty() {
            return;
        }

        let event: AnthropicEvent = match serde_json::from_str(data) {
            Ok(v) => v,
            Err(err) => {
                push_coalesced(out, StreamEvent::error(format!("Invalid Anthropic SSE JSON: {err}")));
                return;
            }
        };

        match event {
            AnthropicEvent::MessageStart { message } => {
                if let Some(usage) = message.usage {
                    if usage.input_tokens.is_some() {
                        self.input_tokens = usage.input_tokens;
                    }
                    if usage.output_tokens.is_some() {
                        self.output_tokens = usage.output_tokens;
                    }
                    if usage.cache_read_input_tokens.is_some() {
                        self.cache_read_tokens = usage.cache_read_input_tokens;
                    }
                    if usage.cache_creation_input_tokens.is_some() {
                        self.cache_write_tokens = usage.cache_creation_input_tokens;
                    }
                }
            }
            AnthropicEvent::ContentBlockStart { index, content_block } => match content_block {
                AnthropicContentBlock::Text { text } => {
                    self.blocks.insert(index, ActiveBlock::Text);
                    if !text.is_empty() {
                        push_coalesced(out, StreamEvent::text_delta(text));
                    }
                }
                AnthropicContentBlock::Thinking { thinking } => {
                    self.blocks.insert(index, ActiveBlock::Thinking);
                    if !thinking.is_empty() {
                        push_coalesced(out, StreamEvent::reasoning_delta(thinking));
                    }
                }
                AnthropicContentBlock::RedactedThinking { data } => {
                    self.blocks.insert(index, ActiveBlock::Thinking);
                    if !data.is_empty() {
                        push_coalesced(out, StreamEvent::reasoning_signature(data));
                    }
                }
                AnthropicContentBlock::ToolUse { id, name } => {
                    self.blocks.insert(index, ActiveBlock::ToolUse { id: id.clone() });
                    push_coalesced(out, StreamEvent::tool_input_start(id, name));
                }
                AnthropicContentBlock::Other => {}
            },
            AnthropicEvent::ContentBlockDelta { index, delta } => match delta {
                AnthropicBlockDelta::TextDelta { text } => {
                    if !text.is_empty() {
                        push_coalesced(out, StreamEvent::text_delta(text));
                    }
                }
                AnthropicBlockDelta::ThinkingDelta { thinking } => {
                    if !thinking.is_empty() {
                        push_coalesced(out, StreamEvent::reasoning_delta(thinking));
                    }
                }
                AnthropicBlockDelta::SignatureDelta { signature } => {
                    if !signature.is_empty() {
                        push_coalesced(out, StreamEvent::reasoning_signature(signature));
                    }
                }
                AnthropicBlockDelta::InputJsonDelta { partial_json } => {
                    if !partial_json.is_empty() {
                        if let Some(ActiveBlock::ToolUse { id }) = self.blocks.get(&index) {
                            push_coalesced(out, StreamEvent::tool_input_delta(id.clone(), partial_json));
                        }
                    }
                }
                AnthropicBlockDelta::Other => {}
            },
            AnthropicEvent::ContentBlockStop { index } => {
                if let Some(ActiveBlock::ToolUse { id }) = self.blocks.remove(&index) {
                    push_coalesced(out, StreamEvent::tool_input_end(id));
                }
            }
            AnthropicEvent::MessageDelta { delta, usage } => {
                if let Some(reason) = delta.stop_reason {
                    self.finish_reason = Some(map_stop_reason(&reason).to_string());
                }
                if let Some(u) = usage {
                    if u.output_tokens.is_some() {
                        self.output_tokens = u.output_tokens;
                    }
                    if u.input_tokens.is_some() {
                        self.input_tokens = u.input_tokens;
                    }
                    if u.cache_read_input_tokens.is_some() {
                        self.cache_read_tokens = u.cache_read_input_tokens;
                    }
                    if u.cache_creation_input_tokens.is_some() {
                        self.cache_write_tokens = u.cache_creation_input_tokens;
                    }
                }
            }
            AnthropicEvent::MessageStop {} => {
                self.emit_finish(out);
            }
            AnthropicEvent::Ping {} | AnthropicEvent::Unknown => {}
            AnthropicEvent::Error { error } => {
                let msg = error
                    .get("message")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| error.to_string());
                push_coalesced(out, StreamEvent::error(msg));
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
        let mut indices: Vec<usize> = self.blocks.keys().copied().collect();
        indices.sort_unstable();
        for idx in indices {
            if let Some(ActiveBlock::ToolUse { id }) = self.blocks.remove(&idx) {
                push_coalesced(out, StreamEvent::tool_input_end(id));
            }
        }
        if self.input_tokens.is_some()
            || self.output_tokens.is_some()
            || self.cache_read_tokens.is_some()
            || self.cache_write_tokens.is_some()
        {
            push_coalesced(
                out,
                StreamEvent::usage(
                    self.input_tokens,
                    self.output_tokens,
                    None,
                    self.cache_read_tokens,
                    self.cache_write_tokens,
                ),
            );
        }
        let reason = self.finish_reason.take().unwrap_or_else(|| "other".to_string());
        push_coalesced(out, StreamEvent::finish(reason));
    }
}
