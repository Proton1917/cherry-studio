mod anthropic;
mod openai;
mod openai_responses;
mod sse;

use napi::bindgen_prelude::*;
use napi_derive::napi;

use anthropic::AnthropicNormalizer;
use openai::OpenAiNormalizer;
use openai_responses::OpenAiResponsesNormalizer;
use sse::{SseDecoder, SseFrame};

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamEvent {
    pub kind: String,
    pub delta: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub finish_reason: Option<String>,
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub reasoning_tokens: Option<u32>,
    pub cache_read_tokens: Option<u32>,
    pub cache_write_tokens: Option<u32>,
    pub error_message: Option<String>,
}

impl StreamEvent {
    fn base(kind: &str) -> Self {
        Self {
            kind: kind.to_string(),
            delta: None,
            tool_call_id: None,
            tool_name: None,
            finish_reason: None,
            input_tokens: None,
            output_tokens: None,
            reasoning_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            error_message: None,
        }
    }

    pub fn text_delta(delta: String) -> Self {
        let mut e = Self::base("text-delta");
        e.delta = Some(delta);
        e
    }

    pub fn reasoning_delta(delta: String) -> Self {
        let mut e = Self::base("reasoning-delta");
        e.delta = Some(delta);
        e
    }

    pub fn reasoning_signature(sig: String) -> Self {
        let mut e = Self::base("reasoning-signature");
        e.delta = Some(sig);
        e
    }

    pub fn tool_input_start(id: String, name: String) -> Self {
        let mut e = Self::base("tool-input-start");
        e.tool_call_id = Some(id);
        e.tool_name = Some(name);
        e
    }

    pub fn tool_input_delta(id: String, delta: String) -> Self {
        let mut e = Self::base("tool-input-delta");
        e.tool_call_id = Some(id);
        e.delta = Some(delta);
        e
    }

    pub fn tool_input_end(id: String) -> Self {
        let mut e = Self::base("tool-input-end");
        e.tool_call_id = Some(id);
        e
    }

    pub fn usage(
        input_tokens: Option<u32>,
        output_tokens: Option<u32>,
        reasoning_tokens: Option<u32>,
        cache_read_tokens: Option<u32>,
        cache_write_tokens: Option<u32>,
    ) -> Self {
        let mut e = Self::base("usage");
        e.input_tokens = input_tokens;
        e.output_tokens = output_tokens;
        e.reasoning_tokens = reasoning_tokens;
        e.cache_read_tokens = cache_read_tokens;
        e.cache_write_tokens = cache_write_tokens;
        e
    }

    pub fn finish(reason: String) -> Self {
        let mut e = Self::base("finish");
        e.finish_reason = Some(reason);
        e
    }

    pub fn error(message: String) -> Self {
        let mut e = Self::base("error");
        e.error_message = Some(message);
        e
    }
}

/// Coalesces adjacent delta events of the same kind (and tool_call_id) within a single push batch.
pub(crate) fn push_coalesced(out: &mut Vec<StreamEvent>, next: StreamEvent) {
    if let Some(last) = out.last_mut() {
        let same_text_or_reasoning = last.kind == next.kind
            && matches!(
                last.kind.as_str(),
                "text-delta" | "reasoning-delta" | "reasoning-signature"
            );
        let same_tool_delta = last.kind == "tool-input-delta"
            && next.kind == "tool-input-delta"
            && last.tool_call_id == next.tool_call_id;

        if same_text_or_reasoning || same_tool_delta {
            if let (Some(prev_delta), Some(next_delta)) = (&mut last.delta, next.delta.as_deref()) {
                prev_delta.push_str(next_delta);
                return;
            }
        }
    }
    out.push(next);
}

enum ProtocolState {
    OpenAi(OpenAiNormalizer),
    OpenAiResponses(OpenAiResponsesNormalizer),
    Anthropic(AnthropicNormalizer),
}

#[napi]
pub struct SseStreamParser {
    decoder: SseDecoder,
    protocol: ProtocolState,
    frames_buf: Vec<SseFrame>,
}

#[napi]
impl SseStreamParser {
    #[napi(constructor)]
    pub fn new(protocol: String) -> Result<Self> {
        let protocol = match protocol.as_str() {
            "openai" => ProtocolState::OpenAi(OpenAiNormalizer::default()),
            "xai" => ProtocolState::OpenAi(OpenAiNormalizer::new_xai()),
            "openai-responses" => ProtocolState::OpenAiResponses(OpenAiResponsesNormalizer::default()),
            "anthropic" => ProtocolState::Anthropic(AnthropicNormalizer::default()),
            other => {
                return Err(Error::from_reason(format!(
                    "Unsupported SSE protocol: {other} (expected 'openai', 'xai', 'openai-responses', or 'anthropic')"
                )))
            }
        };
        Ok(Self {
            decoder: SseDecoder::default(),
            protocol,
            frames_buf: Vec::new(),
        })
    }

    #[napi]
    pub fn push(&mut self, chunk: Buffer) -> Vec<StreamEvent> {
        self.frames_buf.clear();
        self.decoder.push(chunk.as_ref(), &mut self.frames_buf);
        let mut events = Vec::new();
        for frame in &self.frames_buf {
            match &mut self.protocol {
                ProtocolState::OpenAi(n) => n.process_frame(frame, &mut events),
                ProtocolState::OpenAiResponses(n) => n.process_frame(frame, &mut events),
                ProtocolState::Anthropic(n) => n.process_frame(frame, &mut events),
            }
        }
        events
    }

    #[napi]
    pub fn finish(&mut self) -> Vec<StreamEvent> {
        self.frames_buf.clear();
        self.decoder.finish(&mut self.frames_buf);
        let mut events = Vec::new();
        for frame in &self.frames_buf {
            match &mut self.protocol {
                ProtocolState::OpenAi(n) => n.process_frame(frame, &mut events),
                ProtocolState::OpenAiResponses(n) => n.process_frame(frame, &mut events),
                ProtocolState::Anthropic(n) => n.process_frame(frame, &mut events),
            }
        }
        match &mut self.protocol {
            ProtocolState::OpenAi(n) => n.finish(&mut events),
            ProtocolState::OpenAiResponses(n) => n.finish(&mut events),
            ProtocolState::Anthropic(n) => n.finish(&mut events),
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_chunked(protocol: &str, raw: &[u8], chunk_size: usize) -> Vec<StreamEvent> {
        let mut parser = SseStreamParser::new(protocol.to_string()).unwrap();
        let mut all = Vec::new();
        for slice in raw.chunks(chunk_size) {
            for ev in parser.push(Buffer::from(slice.to_vec())) {
                push_coalesced(&mut all, ev);
            }
        }
        for ev in parser.finish() {
            push_coalesced(&mut all, ev);
        }
        all
    }

    #[test]
    fn openai_utf8_split_across_1_byte_chunks() {
        let sse = concat!(
            "\u{FEFF}: OPENROUTER PROCESSING\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"思考中\"}}]}\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好🚀\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5}}\n\n",
            "data: [DONE]\n\n"
        );
        let one_byte = run_chunked("openai", sse.as_bytes(), 1);
        let whole = run_chunked("openai", sse.as_bytes(), sse.len());
        assert_eq!(one_byte, whole);
        assert_eq!(one_byte[0].kind, "reasoning-delta");
        assert_eq!(one_byte[0].delta.as_deref(), Some("思考中"));
        assert_eq!(one_byte[1].kind, "text-delta");
        assert_eq!(one_byte[1].delta.as_deref(), Some("你好🚀"));
    }

    #[test]
    fn anthropic_thinking_tool_text_split_across_3_byte_chunks() {
        let sse = concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":12,\"cache_read_input_tokens\":4}}}\n\n",
            "event: ping\ndata: {\"type\":\"ping\"}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"先算\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig123\"}}\n\n",
            "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"calc\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"x\\\":1}\"}}\n\n",
            "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":9}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        let three_byte = run_chunked("anthropic", sse.as_bytes(), 3);
        let whole = run_chunked("anthropic", sse.as_bytes(), sse.len());
        assert_eq!(three_byte, whole);
    }
}
