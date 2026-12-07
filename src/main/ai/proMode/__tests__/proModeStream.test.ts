import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

import type { LanguageModelV3Prompt, LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { readUIMessageStream, tool, type UIMessage } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { CherryUIMessage } from '@shared/data/types/message'
import { ENDPOINT_TYPE } from '@shared/data/types/model'

const repoRoot = path.resolve(import.meta.dirname, '../../../../..')

vi.mock('@application', () => ({
  application: {
    getPath: (key: string) => {
      if (key === 'feature.pro_mode.native_file') {
        return path.join(repoRoot, 'resources/binaries', `${process.platform}-${process.arch}`, 'pro-mode.node')
      }
      return path.join(repoRoot, key)
    }
  }
}))

import { makeModel, makeProvider } from '../../__tests__/fixtures'
import { ALL_MEDIA } from '../../messages/messageCapabilities'
import { toModelMessages } from '../../messages/messageRules'
import { Agent } from '../../runtime/aiSdk'
import { withReasoningTimingMetadata } from '../../streamManager/withReasoningTimingMetadata'
import { createProModeStream, resolveCollaborativeProMode } from '../index'

const ZERO_V3_USAGE = {
  inputTokens: { total: 10, noCache: 2, cacheRead: 8, cacheWrite: 0 },
  outputTokens: { total: 20, text: 10, reasoning: 10 }
}

function streamParts(parts: LanguageModelV3StreamPart[]) {
  return {
    stream: convertArrayToReadableStream([
      ...parts,
      {
        type: 'finish' as const,
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: ZERO_V3_USAGE
      }
    ])
  }
}

function toolCallStreamParts(reasoning: string, toolCallId: string, toolName: string, inputJson: string) {
  return {
    stream: convertArrayToReadableStream([
      { type: 'reasoning-start' as const, id: 'r0' },
      { type: 'reasoning-delta' as const, id: 'r0', delta: reasoning },
      { type: 'reasoning-end' as const, id: 'r0' },
      {
        type: 'tool-call' as const,
        toolCallId,
        toolName,
        input: inputJson
      },
      {
        type: 'finish' as const,
        finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
        usage: ZERO_V3_USAGE
      }
    ])
  }
}

function promptContains(prompt: LanguageModelV3Prompt, needle: string): boolean {
  return JSON.stringify(prompt).includes(needle)
}

function summaryGenerator(model: MockLanguageModelV3) {
  const agent = new Agent({
    contextOwner: 'caller',
    providerId: 'openai',
    providerSettings: { apiKey: 'test-key' },
    modelId: 'gpt-4o-mini',
    wrapModel: () => model
  })
  return (prompt: string, signal: AbortSignal) => agent.generate({ prompt }, signal)
}

async function collectFinalMessage(stream: ReadableStream): Promise<CherryUIMessage | undefined> {
  const timed = withReasoningTimingMetadata(stream)
  const reader = readUIMessageStream<CherryUIMessage>({ stream: timed }).getReader()
  let last: CherryUIMessage | undefined
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      last = value
    }
  } finally {
    reader.releaseLock()
  }
  return last
}

describe('pro.mode collaborative execution', () => {
  const provider = makeProvider({
    id: 'deepseek',
    endpointConfigs: { [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: { adapterFamily: 'deepseek' } }
  })
  const model = makeModel({
    id: 'deepseek::deepseek-v4-pro',
    providerId: 'deepseek',
    apiModelId: 'deepseek-v4-pro',
    reasoning: { selectableEfforts: ['none', 'low', 'high', 'max'] }
  })
  const initialMessages: UIMessage[] = [
    {
      id: 'user-1',
      role: 'user',
      parts: [{ type: 'text', text: '设实数 a+b+c=3，判断 (ab)^(4/3)+(bc)^(4/3)+(ca)^(4/3) >= 3 是否恒成立。' }]
    }
  ]

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('activates only for deepseek-v4-pro with matching proModeModelId in desktop chat turns', () => {
    expect(
      resolveCollaborativeProMode({ proModeModelId: model.id }, provider, model, ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS)
    ).toMatchObject({ kind: 'collaborative', adapter: 'deepseek' })
    expect(
      resolveCollaborativeProMode({ proModeModelId: undefined }, provider, model, ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS)
    ).toBeUndefined()
    expect(
      resolveCollaborativeProMode(
        { contextOwner: 'caller', proModeModelId: model.id },
        provider,
        model,
        ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
      )
    ).toBeUndefined()
  })

  it('continues after a stalled summary, delivers inline counterexamples, and keeps summaries out of replay', async () => {
    const step0Prompts: string[] = []
    let pythonExecutions = 0
    let routeIndexCounter = 0
    let conversationCalls = 0

    const mockModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: '### 反例指出了题设缺少的条件\n代入 (3, 1, -1) 与 (3, 0, 0) 后，确认仅凭三数之和为 3 无法使原不等式恒成立。'
          }
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: ZERO_V3_USAGE,
        warnings: []
      }),
      doStream: async ({ prompt }) => {
        conversationCalls += 1
        if (promptContains(prompt, '多路并行深度探索、交叉核验与验算汇总')) {
          return streamParts([
            { type: 'reasoning-start', id: 'synth-r' },
            { type: 'reasoning-delta', id: 'synth-r', delta: '合答内部核对不向用户展示' },
            { type: 'reasoning-end', id: 'synth-r' },
            { type: 'text-start', id: 'synth-t' },
            {
              type: 'text-delta',
              id: 'synth-t',
              delta: '仅凭 a + b + c = 3 时原不等式不成立，取 (3, 0, 0) 即可验证。'
            },
            { type: 'text-end', id: 'synth-t' }
          ])
        }

        if (promptContains(prompt, '你的路线标识为 A')) {
          // Follow-up after receiving B's counterexample!
          expect(promptContains(prompt, '(3, 1, -1)')).toBe(true)
          return streamParts([
            { type: 'reasoning-start', id: 'ra1' },
            { type: 'reasoning-delta', id: 'ra1', delta: '核实反例成立' },
            { type: 'reasoning-end', id: 'ra1' },
            { type: 'text-start', id: 'ta1' },
            { type: 'text-delta', id: 'ta1', delta: '不恒成立，反例核实无误' },
            { type: 'text-end', id: 'ta1' }
          ])
        }

        if (promptContains(prompt, 'tool-result') || promptContains(prompt, 'py#1')) {
          return streamParts([
            { type: 'reasoning-start', id: 'rb1' },
            {
              type: 'reasoning-delta',
              id: 'rb1',
              delta: '<send to="A" kind="counterexample">取 (3, 1, -1) 与 (3, 0, 0) 原不等式不成立</send> 继续收尾'
            },
            { type: 'reasoning-end', id: 'rb1' },
            { type: 'text-start', id: 'tb1' },
            { type: 'text-delta', id: 'tb1', delta: '不恒成立，已由 py#1 验算' },
            { type: 'text-end', id: 'tb1' }
          ])
        }

        step0Prompts.push(JSON.stringify(prompt))
        const slot = routeIndexCounter++
        if (slot === 0) {
          // Route A: emits status, finishes without knowing counterexample yet, then gets woken when B sends counterexample!
          return streamParts([
            { type: 'reasoning-start', id: 'ra0' },
            { type: 'reasoning-delta', id: 'ra0', delta: '<status>正面检验对称点局部凸性</status>' },
            { type: 'reasoning-end', id: 'ra0' },
            { type: 'text-start', id: 'ta0' },
            { type: 'text-delta', id: 'ta0', delta: '初步猜测成立' },
            { type: 'text-end', id: 'ta0' }
          ])
        }
        if (slot === 1 || slot === 2) {
          // Routes B and C both invoke the exact same Python check -> deduplicated to 1 execution!
          return toolCallStreamParts(
            '<status>调用 Python 检验边界数组</status>',
            `py-call-${slot}`,
            'mcp__python__python_execute',
            '{"code":"print((3*0)**(4/3))"}'
          )
        }
        // Route D: independent milestone
        return streamParts([
          { type: 'reasoning-start', id: 'rd0' },
          { type: 'reasoning-delta', id: 'rd0', delta: '<status>独立核实 a=b=c=1 取等点等于 3</status>' },
          { type: 'reasoning-end', id: 'rd0' },
          { type: 'text-start', id: 'td0' },
          { type: 'text-delta', id: 'td0', delta: '取 (3,0,0) 时左式为 0，不恒成立' },
          { type: 'text-end', id: 'td0' }
        ])
      }
    })

    const pythonTool = tool({
      description: 'Run Python via MCP',
      inputSchema: z.object({ code: z.string() }),
      execute: async () => {
        pythonExecutions += 1
        await new Promise((r) => setTimeout(r, 20))
        return { content: [{ type: 'text', text: '0.0' }] }
      }
    })

    const abortController = new AbortController()
    let receivedStalledRequest = false
    const stalled = createServer((request) => {
      request.resume()
      receivedStalledRequest = true
    })
    stalled.listen(0, '127.0.0.1')
    await once(stalled, 'listening')
    const { port } = stalled.address() as AddressInfo
    const stalledQuickModel = new Agent({
      contextOwner: 'caller',
      providerId: 'openai',
      providerSettings: { apiKey: 'local-summary-test', baseURL: `http://127.0.0.1:${port}/v1` },
      modelId: 'gpt-4o-mini',
      options: { maxRetries: 0 }
    })
    let stalledSignal: AbortSignal | undefined
    const generateSummary = summaryGenerator(mockModel)
    const stream = createProModeStream({
      messageId: 'assistant-pro-1',
      initialMessages,
      provider,
      model,
      endpointType: ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS,
      sdkConfig: {
        providerId: 'deepseek',
        providerOptionsKey: 'deepseek',
        modelId: 'deepseek-v4-pro',
        providerSettings: { apiKey: 'test-key', baseURL: 'https://api.deepseek.com/v1' }
      },
      plugins: [],
      wrapModel: () => mockModel,
      generateSummary: (prompt, signal) => {
        if (stalledSignal) return generateSummary(prompt, signal)
        stalledSignal = signal
        return stalledQuickModel.generate({ prompt }, signal)
      },
      tools: { mcp__python__python_execute: pythonTool },
      system: '你是一位严谨的数学助手。',
      options: {},
      hookParts: [],
      mediaCapabilities: ALL_MEDIA,
      toolResultMediaCapabilities: ALL_MEDIA,
      signal: abortController.signal,
      coordinatorOverrides: {
        firstSummaryMs: 10,
        interactionDebounceMs: 5,
        minExploreMs: 5,
        summaryTimeoutMs: 125
      }
    })

    let finalMessage: CherryUIMessage | undefined
    try {
      finalMessage = await collectFinalMessage(stream)
    } finally {
      stalled.closeAllConnections()
      await new Promise<void>((resolve) => stalled.close(() => resolve()))
    }
    expect(receivedStalledRequest).toBe(true)
    expect(stalledSignal?.reason?.name).toBe('TimeoutError')
    expect(abortController.signal.aborted).toBe(false)
    expect(finalMessage).toBeDefined()
    expect(finalMessage?.id).toBe('assistant-pro-1')
    expect(finalMessage?.metadata?.thinkingTokens).toEqual({ count: conversationCalls * 10, estimated: false })
    expect(finalMessage?.metadata?.stats?.outputTokenDetails?.reasoningTokens).toBeGreaterThan(conversationCalls * 10)

    // All 4 routes received byte-identical Step 0 prompts for prefix KV cache sharing.
    expect(step0Prompts).toHaveLength(4)
    expect(new Set(step0Prompts).size).toBe(1)

    // Identical Python tool calls across routes executed only once via singleflight deduplication.
    expect(pythonExecutions).toBe(1)

    // UI message contains ONLY step-start, one public summary reasoning part, and one final text part — zero tool cards!
    const partTypes = finalMessage!.parts.map((p) => p.type)
    expect(partTypes).toEqual(['step-start', 'reasoning', 'text'])

    const reasoningPart = finalMessage!.parts[1] as Extract<CherryUIMessage['parts'][number], { type: 'reasoning' }>
    expect(reasoningPart.text).toContain('**反例指出了题设缺少的条件**')
    expect(reasoningPart.text).not.toContain('###')
    expect(reasoningPart.text).not.toContain('合答内部核对不向用户展示')
    expect(reasoningPart.providerMetadata?.cherry).toMatchObject({ reasoningKind: 'summary' })

    const textPart = finalMessage!.parts[2] as Extract<CherryUIMessage['parts'][number], { type: 'text' }>
    expect(textPart.text).toContain('仅凭 a + b + c = 3 时原不等式不成立')

    // Next-turn replay strips the public summary so it never leaks back as DeepSeek reasoning_content.
    const nextTurnModelMessages = await toModelMessages([
      ...initialMessages,
      finalMessage!,
      { id: 'user-2', role: 'user', parts: [{ type: 'text', text: '若补充 a,b,c > 0 呢？' }] }
    ])
    const serializedReplay = JSON.stringify(nextTurnModelMessages)
    expect(serializedReplay).toContain('仅凭 a + b + c = 3 时原不等式不成立')
    expect(serializedReplay).not.toContain('反例指出了题设缺少的条件')
  })

  it('retains already-published summary sections cleanly when the user aborts mid-exploration', async () => {
    const abortController = new AbortController()

    const mockModel = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: '**梳理对称约束条件**\n\n正在检查三数之和固定时的边界行为。' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: ZERO_V3_USAGE,
        warnings: []
      }),
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'reasoning-start', id: 'r-long' })
            controller.enqueue({
              type: 'reasoning-delta',
              id: 'r-long',
              delta: '<status>长时推导进行中</status> 尝试展开对称多项式...'
            })
            abortSignal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(abortSignal.reason ?? new DOMException('Aborted', 'AbortError'))
                } catch {
                  // Already closed.
                }
              },
              { once: true }
            )
          }
        })
      })
    })

    const stream = createProModeStream({
      messageId: 'assistant-abort-1',
      initialMessages,
      provider,
      model,
      endpointType: ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS,
      sdkConfig: {
        providerId: 'deepseek',
        providerOptionsKey: 'deepseek',
        modelId: 'deepseek-v4-pro',
        providerSettings: { apiKey: 'test-key', baseURL: 'https://api.deepseek.com/v1' }
      },
      plugins: [],
      wrapModel: () => mockModel,
      generateSummary: summaryGenerator(mockModel),
      options: {},
      hookParts: [],
      mediaCapabilities: ALL_MEDIA,
      toolResultMediaCapabilities: ALL_MEDIA,
      signal: abortController.signal,
      coordinatorOverrides: {
        firstSummaryMs: 15
      }
    })

    const timed = withReasoningTimingMetadata(stream)
    const reader = readUIMessageStream<CherryUIMessage>({ stream: timed }).getReader()
    let latest: CherryUIMessage | undefined
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      latest = value
      const reasoning = value.parts.find((p) => p.type === 'reasoning')
      if (reasoning && 'text' in reasoning && reasoning.text.includes('**梳理对称约束条件**')) {
        abortController.abort(new DOMException('User stopped stream', 'AbortError'))
      }
    }
    reader.releaseLock()

    expect(latest).toBeDefined()
    const savedReasoning = latest!.parts.find((p) => p.type === 'reasoning')
    expect(savedReasoning && 'text' in savedReasoning ? savedReasoning.text : '').toContain('**梳理对称约束条件**')
  })

  it('executes structured tools with toModelOutput without double-conversion or empty reasoning artifacts', async () => {
    let callIdx = 0
    let synthesisSawToolChoice = false
    const toolResults: string[] = []
    const fileText = await readFile(path.join(repoRoot, 'native/pro-mode/Cargo.toml'), 'utf8')

    const readTool = tool({
      description: 'Read structured document',
      inputSchema: z.object({ path: z.string() }),
      execute: async () => ({ text: await readFile(path.join(repoRoot, 'native/pro-mode/Cargo.toml'), 'utf8') }),
      toModelOutput: async ({ input, output, toolCallId }) => ({
        type: 'text' as const,
        value: `${toolCallId} ${input.path}\n${output.text}`
      })
    })

    const mockModel = new MockLanguageModelV3({
      doStream: async (params) => {
        const hasSynthesis = JSON.stringify(params.prompt).includes('多路并行深度探索')
        if (hasSynthesis) {
          synthesisSawToolChoice = params.toolChoice !== undefined
          return streamParts([
            { type: 'text-start', id: 'syn-t' },
            { type: 'text-delta', id: 'syn-t', delta: '综合四路查证：文档内容为 DOC(spec.md)。' },
            { type: 'text-end', id: 'syn-t' }
          ])
        }

        const hasToolOutput = params.prompt.some((m) => m.role === 'tool')
        if (hasToolOutput) {
          const toolMsg = params.prompt.find((m) => m.role === 'tool')
          for (const part of toolMsg?.content ?? []) {
            if (part.type === 'tool-result' && part.output.type === 'text') toolResults.push(part.output.value)
          }
          return streamParts([
            { type: 'text-start', id: 'rt-1' },
            { type: 'text-delta', id: 'rt-1', delta: '已核实 DOC(spec.md)' },
            { type: 'text-end', id: 'rt-1' }
          ])
        }

        const idx = callIdx++
        if (idx === 0) {
          return toolCallStreamParts('先读取 spec.md', 'tc-read-1', 'read_file', '{"path":"spec.md"}')
        }
        return streamParts([
          { type: 'text-start', id: `t-${idx}` },
          { type: 'text-delta', id: `t-${idx}`, delta: '已核实 DOC(spec.md)' },
          { type: 'text-end', id: `t-${idx}` }
        ])
      }
    })

    const abortController = new AbortController()
    const stream = createProModeStream({
      messageId: 'assistant-structured-tool-1',
      initialMessages,
      provider,
      model,
      endpointType: ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS,
      sdkConfig: {
        providerId: 'deepseek',
        providerOptionsKey: 'deepseek',
        modelId: 'deepseek-v4-pro',
        providerSettings: { apiKey: 'test-key', baseURL: 'https://api.deepseek.com/v1' }
      },
      plugins: [],
      wrapModel: () => mockModel,
      tools: { read_file: readTool },
      options: { toolChoice: 'auto', activeTools: ['read_file'] },
      hookParts: [],
      mediaCapabilities: ALL_MEDIA,
      toolResultMediaCapabilities: ALL_MEDIA,
      signal: abortController.signal,
      coordinatorOverrides: {
        minExploreMs: 5,
        firstSummaryMs: 60_000
      }
    })

    const finalMessage = await collectFinalMessage(stream)
    expect(finalMessage).toBeDefined()
    expect(synthesisSawToolChoice).toBe(false)
    expect(toolResults.some((value) => value.includes(`tc-read-1 spec.md\n${fileText}`))).toBe(true)
    // No summary was published, so no empty reasoning part should be emitted.
    expect(finalMessage!.parts.some((p) => p.type === 'reasoning')).toBe(false)
    const textPart = finalMessage!.parts.find((p) => p.type === 'text')
    expect(textPart && 'text' in textPart ? textPart.text : '').toContain('DOC(spec.md)')
  })

  it('dynamically spawns a focused verification route on blocking claims and feeds the refuted claim graph to synthesis', async () => {
    let initialSeq = 0
    let sawDynamicFocusRoute = false
    let synthesisSawRefutedGraph = false

    const mockModel = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        const serialized = JSON.stringify(prompt)
        if (
          serialized.includes('synthesized record from parallel deep exploration') ||
          serialized.includes('多路并行深度探索')
        ) {
          if (serialized.includes('[Global Claim & Evidence Graph]') && serialized.includes('refuted')) {
            synthesisSawRefutedGraph = true
          }
          return streamParts([
            { type: 'text-start', id: 'syn-v2' },
            { type: 'text-delta', id: 'syn-v2', delta: 'Claim C1 was refuted near boundary a -> 3.' },
            { type: 'text-end', id: 'syn-v2' }
          ])
        }

        const hasToolOutput = prompt.some((m) => m.role === 'tool')
        if (!hasToolOutput && serialized.includes('Focus on Claim C1')) {
          sawDynamicFocusRoute = true
          return toolCallStreamParts(
            'Testing C1 boundary',
            'tc-refute-c1',
            'refute_claim',
            '{"claim_id":"C1","counterexample":"a=2.99, b=0.005, c=0.005 yields < 3"}'
          )
        }

        if (!hasToolOutput && initialSeq++ === 0) {
          return toolCallStreamParts(
            'Flagging hard boundary lemma',
            'tc-propose-c1',
            'propose_claim',
            '{"statement":"Inequality holds near boundary a -> 3","blocking":true}'
          )
        }

        return toolCallStreamParts(
          'Submitting candidate',
          `tc-sub-${initialSeq}`,
          'submit_candidate',
          '{"answer":"Fails near boundary a -> 3","confidence":"high"}'
        )
      }
    })

    const englishMessages: UIMessage[] = [
      {
        id: 'user-en-1',
        role: 'user',
        parts: [{ type: 'text', text: 'Determine whether the inequality holds near a -> 3.' }]
      }
    ]

    const stream = createProModeStream({
      messageId: 'assistant-v2-adaptive-1',
      initialMessages: englishMessages,
      provider,
      model,
      endpointType: ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS,
      sdkConfig: {
        providerId: 'deepseek',
        providerOptionsKey: 'deepseek',
        modelId: 'deepseek-v4-pro',
        providerSettings: { apiKey: 'test-key', baseURL: 'https://api.deepseek.com/v1' }
      },
      plugins: [],
      wrapModel: () => mockModel,
      options: {},
      hookParts: [],
      mediaCapabilities: ALL_MEDIA,
      toolResultMediaCapabilities: ALL_MEDIA,
      signal: new AbortController().signal,
      coordinatorOverrides: {
        policy: 'adaptive',
        initialRoutes: 2,
        maxRoutes: 4,
        maxStepsPerRoute: 2,
        minExploreMs: 5,
        firstSummaryMs: 60_000
      }
    })

    const finalMessage = await collectFinalMessage(stream)
    expect(finalMessage).toBeDefined()
    expect(sawDynamicFocusRoute).toBe(true)
    expect(synthesisSawRefutedGraph).toBe(true)
    const textPart = finalMessage!.parts.find((p) => p.type === 'text')
    expect(textPart && 'text' in textPart ? textPart.text : '').toContain('Claim C1 was refuted')
  })
})
