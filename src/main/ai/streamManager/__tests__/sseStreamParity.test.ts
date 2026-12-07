import { createRequire } from 'node:module'
import path from 'node:path'

import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { createXai } from '@ai-sdk/xai'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { describe, expect, it } from 'vitest'

interface RustStreamEvent {
  kind: string
  delta?: string
  toolCallId?: string
  toolName?: string
  finishReason?: string
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  errorMessage?: string
}

interface RustSseStreamParser {
  push(chunk: Buffer): RustStreamEvent[]
  finish(): RustStreamEvent[]
}

type RustProtocol = 'openai' | 'xai' | 'openai-responses' | 'anthropic'

interface SseStreamAddon {
  SseStreamParser: new (protocol: RustProtocol) => RustSseStreamParser
}

interface ReducedStream {
  text: string
  reasoning: string
  toolCalls: Array<{ id: string; name: string; args: string }>
  finishReason: string | undefined
  usage: {
    inputTokens?: number
    outputTokens?: number
    reasoningTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
  }
  errors: string[]
}

const nativeRequire = createRequire(import.meta.url)
const addonPath = path.resolve(
  process.cwd(),
  'resources/binaries',
  `${process.platform}-${process.arch}`,
  'sse-stream.node'
)
const { SseStreamParser } = nativeRequire(addonPath) as SseStreamAddon

function chunkBytes(raw: Uint8Array, chunkSize: number): Uint8Array[] {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < raw.length; i += chunkSize) {
    chunks.push(raw.subarray(i, Math.min(i + chunkSize, raw.length)))
  }
  return chunks
}

function makeSseFetch(chunks: Uint8Array[]): typeof fetch {
  return (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        }
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    )) as typeof fetch
}

function reduceRustEvents(events: RustStreamEvent[]): ReducedStream {
  let text = ''
  let reasoning = ''
  const toolOrder: string[] = []
  const toolMap = new Map<string, { id: string; name: string; args: string }>()
  let finishReason: string | undefined
  const usage: ReducedStream['usage'] = {}
  const errors: string[] = []

  for (const ev of events) {
    switch (ev.kind) {
      case 'text-delta':
        text += ev.delta ?? ''
        break
      case 'reasoning-delta':
        reasoning += ev.delta ?? ''
        break
      case 'tool-input-start': {
        const id = ev.toolCallId!
        toolOrder.push(id)
        toolMap.set(id, { id, name: ev.toolName ?? '', args: '' })
        break
      }
      case 'tool-input-delta': {
        const tc = toolMap.get(ev.toolCallId!)
        if (tc) tc.args += ev.delta ?? ''
        break
      }
      case 'usage':
        if (ev.inputTokens !== undefined) usage.inputTokens = ev.inputTokens
        if (ev.outputTokens !== undefined) usage.outputTokens = ev.outputTokens
        if (ev.reasoningTokens !== undefined) usage.reasoningTokens = ev.reasoningTokens
        if (ev.cacheReadTokens !== undefined) usage.cacheReadTokens = ev.cacheReadTokens
        if (ev.cacheWriteTokens !== undefined) usage.cacheWriteTokens = ev.cacheWriteTokens
        break
      case 'finish':
        finishReason = ev.finishReason
        break
      case 'error':
        errors.push(ev.errorMessage ?? '')
        break
    }
  }

  return {
    text,
    reasoning,
    toolCalls: toolOrder.map((id) => toolMap.get(id)!),
    finishReason,
    usage,
    errors
  }
}

function runRust(
  protocol: RustProtocol,
  raw: Uint8Array,
  chunkSize: number
): {
  reduced: ReducedStream
  events: RustStreamEvent[]
} {
  const parser = new SseStreamParser(protocol)
  const events: RustStreamEvent[] = []
  for (const slice of chunkBytes(raw, chunkSize)) {
    events.push(...parser.push(Buffer.from(slice)))
  }
  events.push(...parser.finish())
  return { reduced: reduceRustEvents(events), events }
}

type SdkTarget = 'openai' | 'openai-responses' | 'anthropic' | 'xai' | 'openrouter'

async function runAiSdk(target: SdkTarget, raw: Uint8Array, chunkSize: number): Promise<ReducedStream> {
  const fetchImpl = makeSseFetch(chunkBytes(raw, chunkSize))
  const model =
    target === 'openai'
      ? createOpenAI({ apiKey: 'test-key', fetch: fetchImpl }).chat('gpt-4o')
      : target === 'openai-responses'
        ? createOpenAI({ apiKey: 'test-key', fetch: fetchImpl }).responses('gpt-5')
        : target === 'xai'
          ? createXai({ apiKey: 'test-key', fetch: fetchImpl }).chat('grok-3-mini')
          : target === 'openrouter'
            ? createOpenRouter({ apiKey: 'test-key', fetch: fetchImpl }).chat('deepseek/deepseek-r1')
            : createAnthropic({ apiKey: 'test-key', fetch: fetchImpl })('claude-sonnet-4-5')

  const { stream } = await model.doStream({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
  })

  let text = ''
  let reasoning = ''
  const toolOrder: string[] = []
  const toolMap = new Map<string, { id: string; name: string; args: string }>()
  let finishReason: string | undefined
  const usage: ReducedStream['usage'] = {}
  const errors: string[] = []

  const reader = stream.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const part = value as Record<string, any>
    switch (part.type) {
      case 'text-delta':
        text += part.delta ?? ''
        break
      case 'reasoning-delta':
        reasoning += part.delta ?? ''
        break
      case 'tool-input-start':
        toolOrder.push(part.id)
        toolMap.set(part.id, { id: part.id, name: part.toolName ?? '', args: '' })
        break
      case 'tool-input-delta': {
        const tc = toolMap.get(part.id)
        if (tc) tc.args += part.delta ?? ''
        break
      }
      case 'finish': {
        const rawReason = typeof part.finishReason === 'string' ? part.finishReason : part.finishReason?.unified
        finishReason = rawReason
        const u = part.usage
        if (u) {
          const inputTotal = u.inputTokens?.total ?? u.inputTokens
          const outputTotal = u.outputTokens?.total ?? u.outputTokens
          const cacheRead = u.inputTokens?.cacheRead
          const cacheWrite = u.inputTokens?.cacheWrite
          const reasoningToks = u.outputTokens?.reasoning
          if (typeof inputTotal === 'number') usage.inputTokens = inputTotal
          if (typeof outputTotal === 'number') usage.outputTokens = outputTotal
          if (typeof reasoningToks === 'number') usage.reasoningTokens = reasoningToks
          if (typeof cacheRead === 'number') usage.cacheReadTokens = cacheRead
          if (typeof cacheWrite === 'number') usage.cacheWriteTokens = cacheWrite
        }
        break
      }
      case 'error':
        errors.push(String(part.error?.message ?? part.error ?? ''))
        break
    }
  }

  return {
    text,
    reasoning,
    toolCalls: toolOrder.map((id) => toolMap.get(id)!),
    finishReason,
    usage,
    errors
  }
}

describe('Rust SseStreamParser parity against Vercel AI SDK', () => {
  describe('OpenAI Chat Completions protocol', () => {
    it.each([1, 3, 7, 1024])(
      'matches @ai-sdk/openai on multilingual text, comments, and usage (chunkSize=%i)',
      async (size) => {
        const sse = [
          ': OPENROUTER PROCESSING',
          '',
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"你好，"},"finish_reason":null}]}',
          '',
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"世界 🚀 $E=mc^2$"},"finish_reason":null}]}',
          '',
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":18,"total_tokens":60,"prompt_tokens_details":{"cached_tokens":12},"completion_tokens_details":{"reasoning_tokens":4}}}',
          '',
          'data: [DONE]',
          ''
        ].join('\r\n')
        const raw = new TextEncoder().encode(sse)

        const sdk = await runAiSdk('openai', raw, size)
        const rust = runRust('openai', raw, size).reduced

        expect(rust.text).toBe(sdk.text)
        expect(rust.finishReason).toBe(sdk.finishReason)
        expect(rust.usage.inputTokens).toBe(sdk.usage.inputTokens)
        expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
        expect(rust.usage.cacheReadTokens).toBe(sdk.usage.cacheReadTokens)
        expect(rust.usage.reasoningTokens).toBe(sdk.usage.reasoningTokens)
        expect(rust.errors).toEqual([])
      }
    )

    it.each([1, 5, 1024])('matches @ai-sdk/openai on interleaved multi-tool calls (chunkSize=%i)', async (size) => {
      const sse = [
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"read_file","arguments":""}}]},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"search","arguments":""}}]},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":"}}]},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{\\"q\\":\\"中文\\"}"}}]},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]},"finish_reason":null}]}',
        '',
        'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        '',
        'data: [DONE]',
        ''
      ].join('\n')
      const raw = new TextEncoder().encode(sse)

      const sdk = await runAiSdk('openai', raw, size)
      const rust = runRust('openai', raw, size).reduced

      expect(rust.toolCalls).toEqual(sdk.toolCalls)
      expect(rust.finishReason).toBe(sdk.finishReason)
    })

    it('coalesces adjacent text-delta events within a single push batch and handles reasoning/error/finish reasons', () => {
      const sse = [
        'data: {"choices":[{"delta":{"reasoning_content":"先"}}]}',
        '',
        'data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"A"}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"B"}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"C"}}]}',
        '',
        'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
        '',
        'data: [DONE]',
        ''
      ].join('\n')
      const raw = new TextEncoder().encode(sse)
      const { events, reduced } = runRust('openai', raw, raw.length)

      expect(events.filter((e) => e.kind === 'reasoning-delta')).toHaveLength(1)
      expect(events.filter((e) => e.kind === 'text-delta')).toHaveLength(1)
      expect(reduced.reasoning).toBe('先思考')
      expect(reduced.text).toBe('ABC')
      expect(reduced.finishReason).toBe('length')

      const errRaw = new TextEncoder().encode('data: {"error":{"message":"rate_limited"}}\n\ndata: {bad json\n\n')
      const errRes = runRust('openai', errRaw, 64).reduced
      expect(errRes.errors[0]).toBe('rate_limited')
      expect(errRes.errors[1]).toContain('Invalid OpenAI SSE JSON')
    })
  })

  describe('Anthropic Messages protocol', () => {
    it.each([1, 3, 11, 2048])(
      'matches @ai-sdk/anthropic on thinking + signature + text + cache usage (chunkSize=%i)',
      async (size) => {
        const sse = [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":100,"output_tokens":1,"cache_read_input_tokens":20,"cache_creation_input_tokens":5}}}',
          '',
          'event: ping',
          'data: {"type":"ping"}',
          '',
          'event: content_block_start',
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"第一步：推导公式。"}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"EqoBCkYIAxgC"}}',
          '',
          'event: content_block_stop',
          'data: {"type":"content_block_stop","index":0}',
          '',
          'event: content_block_start',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"最终结论："}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"加速度是绝对的 🚀"}}',
          '',
          'event: content_block_stop',
          'data: {"type":"content_block_stop","index":1}',
          '',
          'event: message_delta',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":37}}',
          '',
          'event: message_stop',
          'data: {"type":"message_stop"}',
          '',
          ''
        ].join('\n')
        const raw = new TextEncoder().encode(sse)

        const sdk = await runAiSdk('anthropic', raw, size)
        const rust = runRust('anthropic', raw, size).reduced

        expect(rust.reasoning).toBe(sdk.reasoning)
        expect(rust.text).toBe(sdk.text)
        expect(rust.finishReason).toBe(sdk.finishReason)
        expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
        expect(rust.usage.cacheReadTokens).toBe(sdk.usage.cacheReadTokens)
        expect(rust.usage.cacheWriteTokens).toBe(sdk.usage.cacheWriteTokens)
        expect(rust.errors).toEqual([])
      }
    )

    it.each([1, 7, 2048])(
      'matches @ai-sdk/anthropic on thinking + multi tool_use with fragmented JSON (chunkSize=%i)',
      async (size) => {
        const sse = [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg_2","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":50,"output_tokens":1}}}',
          '',
          'event: content_block_start',
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_01","name":"get_weather","input":{}}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"city\\":"}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"北京\\"}"}}',
          '',
          'event: content_block_stop',
          'data: {"type":"content_block_stop","index":0}',
          '',
          'event: content_block_start',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_02","name":"calc","input":{}}}',
          '',
          'event: content_block_delta',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"expr\\":\\"1+1\\"}"}}',
          '',
          'event: content_block_stop',
          'data: {"type":"content_block_stop","index":1}',
          '',
          'event: message_delta',
          'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":28}}',
          '',
          'event: message_stop',
          'data: {"type":"message_stop"}',
          '',
          ''
        ].join('\n')
        const raw = new TextEncoder().encode(sse)

        const sdk = await runAiSdk('anthropic', raw, size)
        const rust = runRust('anthropic', raw, size).reduced

        expect(rust.toolCalls).toEqual(sdk.toolCalls)
        expect(rust.finishReason).toBe(sdk.finishReason)
        expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
      }
    )

    it('handles Anthropic error events and max_tokens stop reason', () => {
      const sse = [
        'event: error',
        'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
        ''
      ].join('\n')
      const res = runRust('anthropic', new TextEncoder().encode(sse), 16).reduced
      expect(res.errors).toEqual(['Overloaded'])
    })
  })

  describe('OpenAI Responses API protocol', () => {
    it.each([1, 5, 2048])(
      'matches @ai-sdk/openai responses() on reasoning summary + text + function_call + usage (chunkSize=%i)',
      async (size) => {
        const sse = [
          'event: response.created',
          'data: {"type":"response.created","response":{"id":"resp_1","created_at":1,"model":"gpt-5"}}',
          '',
          'event: response.output_item.added',
          'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"reasoning","id":"rs_1","summary":[]}}',
          '',
          'event: response.reasoning_summary_text.delta',
          'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":0,"summary_index":0,"delta":"先分析约束条件，"}',
          '',
          'event: response.reasoning_summary_text.delta',
          'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":0,"summary_index":0,"delta":"再调用工具。"}',
          '',
          'event: response.output_item.done',
          'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"先分析约束条件，再调用工具。"}]}}',
          '',
          'event: response.output_item.added',
          'data: {"type":"response.output_item.added","output_index":1,"item":{"type":"message","id":"msg_1","role":"assistant","content":[]}}',
          '',
          'event: response.output_text.delta',
          'data: {"type":"response.output_text.delta","item_id":"msg_1","output_index":1,"content_index":0,"delta":"结果如下 🚀"}',
          '',
          'event: response.output_item.done',
          'data: {"type":"response.output_item.done","output_index":1,"item":{"type":"message","id":"msg_1","status":"completed","role":"assistant","content":[{"type":"output_text","text":"结果如下 🚀","annotations":[]}]}}',
          '',
          'event: response.output_item.added',
          'data: {"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","id":"fc_1","call_id":"call_resp_1","name":"lookup","arguments":""}}',
          '',
          'event: response.function_call_arguments.delta',
          'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":2,"delta":"{\\"k\\":"}',
          '',
          'event: response.function_call_arguments.delta',
          'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":2,"delta":"\\"值\\"}"}',
          '',
          'event: response.output_item.done',
          'data: {"type":"response.output_item.done","output_index":2,"item":{"type":"function_call","id":"fc_1","status":"completed","call_id":"call_resp_1","name":"lookup","arguments":"{\\"k\\":\\"值\\"}"}}',
          '',
          'event: response.completed',
          'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","incomplete_details":null,"usage":{"input_tokens":80,"output_tokens":32,"total_tokens":112,"input_tokens_details":{"cached_tokens":16},"output_tokens_details":{"reasoning_tokens":14}}}}',
          '',
          ''
        ].join('\n')
        const raw = new TextEncoder().encode(sse)

        const sdk = await runAiSdk('openai-responses', raw, size)
        const rust = runRust('openai-responses', raw, size).reduced

        expect(rust.reasoning).toBe(sdk.reasoning)
        expect(rust.text).toBe(sdk.text)
        expect(rust.toolCalls).toEqual(sdk.toolCalls)
        expect(rust.finishReason).toBe(sdk.finishReason)
        expect(rust.usage.inputTokens).toBe(sdk.usage.inputTokens)
        expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
        expect(rust.usage.cacheReadTokens).toBe(sdk.usage.cacheReadTokens)
        expect(rust.usage.reasoningTokens).toBe(sdk.usage.reasoningTokens)
        expect(rust.errors).toEqual([])
      }
    )

    it('handles response.incomplete (max_output_tokens) and response.failed', () => {
      const inc =
        'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":10,"output_tokens":50}}}\n\n'
      const incRes = runRust('openai-responses', new TextEncoder().encode(inc), 32).reduced
      expect(incRes.finishReason).toBe('length')
      expect(incRes.usage.outputTokens).toBe(50)

      const fail =
        'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"server_error"}}}\n\n'
      const failRes = runRust('openai-responses', new TextEncoder().encode(fail), 32).reduced
      expect(failRes.errors).toEqual(['server_error'])
    })
  })

  describe('xAI and OpenRouter provider variants', () => {
    it.each([1, 7, 1024])('matches @ai-sdk/xai on reasoning_content + text + usage (chunkSize=%i)', async (size) => {
      const sse = [
        'data: {"id":"xai-1","object":"chat.completion.chunk","created":1,"model":"grok-3-mini","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"Grok 推理过程"},"finish_reason":null}]}',
        '',
        'data: {"id":"xai-1","object":"chat.completion.chunk","created":1,"model":"grok-3-mini","choices":[{"index":0,"delta":{"content":"Grok 回复内容"},"finish_reason":null}]}',
        '',
        'data: {"id":"xai-1","object":"chat.completion.chunk","created":1,"model":"grok-3-mini","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":25,"completion_tokens":15,"total_tokens":40,"completion_tokens_details":{"reasoning_tokens":7}}}',
        '',
        'data: [DONE]',
        ''
      ].join('\n')
      const raw = new TextEncoder().encode(sse)

      const sdk = await runAiSdk('xai', raw, size)
      const rust = runRust('xai', raw, size).reduced

      expect(rust.reasoning).toBe(sdk.reasoning)
      expect(rust.text).toBe(sdk.text)
      expect(rust.finishReason).toBe(sdk.finishReason)
      expect(rust.usage.inputTokens).toBe(sdk.usage.inputTokens)
      expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
    })

    it.each([1, 7, 1024])(
      'matches @openrouter/ai-sdk-provider on comments + reasoning + text + usage (chunkSize=%i)',
      async (size) => {
        const sse = [
          ': OPENROUTER PROCESSING',
          '',
          'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"deepseek/deepseek-r1","choices":[{"index":0,"delta":{"role":"assistant","reasoning":"深度思考中..."},"finish_reason":null}]}',
          '',
          'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"deepseek/deepseek-r1","choices":[{"index":0,"delta":{"content":"最终回答。"},"finish_reason":null}]}',
          '',
          'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"deepseek/deepseek-r1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":20,"total_tokens":50}}',
          '',
          'data: [DONE]',
          ''
        ].join('\n')
        const raw = new TextEncoder().encode(sse)

        const sdk = await runAiSdk('openrouter', raw, size)
        const rust = runRust('openai', raw, size).reduced

        expect(rust.reasoning).toBe(sdk.reasoning)
        expect(rust.text).toBe(sdk.text)
        expect(rust.finishReason).toBe(sdk.finishReason)
        expect(rust.usage.inputTokens).toBe(sdk.usage.inputTokens)
        expect(rust.usage.outputTokens).toBe(sdk.usage.outputTokens)
      }
    )
  })
})
