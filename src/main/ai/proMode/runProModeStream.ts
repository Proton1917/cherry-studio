import { randomUUID } from 'node:crypto'

import {
  type FinishReason,
  type LanguageModelUsage,
  readUIMessageStream,
  stepCountIs,
  tool,
  type Tool,
  type ToolSet,
  type UIMessage,
  type UIMessageChunk
} from 'ai'
import { omit } from 'es-toolkit'
import * as z from 'zod'

import type { AiPlugin } from '@cherrystudio/ai-core'
import { loggerService } from '@logger'
import { t } from '@main/i18n'
import type { EndpointType, Model } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'
import { isFunctionCallingModel } from '@shared/utils/model'
import { resolveProMode } from '@shared/utils/proMode'
import { separateProSummaryHeading } from '@shared/utils/proSummaryHeading'

import { UTILITY_MODEL_TIMEOUT_MS } from '../constants'
import type { MediaCapabilities } from '../messages/messageCapabilities'
import type { SdkConfig } from '../provider/sdkConfig'
import { Agent, type AgentLoopHooks, LiveThinkingTokens, mergeUsage, usageToStats, ZERO_USAGE } from '../runtime/aiSdk'
import { serializeError } from '../utils/serializeError'
import {
  createNativeProCoordinator,
  type NativeCoordinatorAction,
  type NativeCoordinatorConfig,
  type NativeProCoordinator,
  type ProReasoningPolicy
} from './nativeBinding'

type AgentOptions = NonNullable<ConstructorParameters<typeof Agent>[0]['options']>

const logger = loggerService.withContext('pro.mode')

const REASONING_BATCH_MS = 120
const REASONING_BATCH_CHARS = 4_096
const COORDINATOR_TICK_MS = 500

export interface ProModeTimingOverrides {
  communicationEnabled?: boolean
  maxStepsPerRoute?: number
  firstSummaryMs?: number
  summaryIntervalMs?: number
  interactionDebounceMs?: number
  preemptAfterMs?: number
  preemptMinChars?: number
  minExploreMs?: number
  maxExploreMs?: number
  summaryTimeoutMs?: number
  policy?: ProReasoningPolicy
  initialRoutes?: number
  maxRoutes?: number
  totalTokenBudget?: number
  maxCostUsd?: number
  independentExploreMs?: number
  locale?: 'zh' | 'en'
}

export interface ProModeStreamInput {
  adapter?: 'deepseek' | 'generic'
  messageId?: string
  initialMessages: UIMessage[]
  provider: Provider
  model: Model
  endpointType: EndpointType | undefined
  sdkConfig: SdkConfig
  plugins: AiPlugin[]
  wrapModel?: ConstructorParameters<typeof Agent>[0]['wrapModel']
  tools?: ToolSet
  system?: string
  options: AgentOptions
  hookParts: ReadonlyArray<Partial<AgentLoopHooks>>
  createRouteHookParts?: () => ReadonlyArray<Partial<AgentLoopHooks>>
  createSynthesisHookParts?: () => ReadonlyArray<Partial<AgentLoopHooks>>
  disposeTurnResources?: () => Promise<void>
  mediaCapabilities: MediaCapabilities
  toolResultMediaCapabilities: MediaCapabilities
  signal: AbortSignal
  generateSummary?: (prompt: string, signal: AbortSignal) => Promise<{ text: string; usage?: LanguageModelUsage }>
  coordinatorOverrides?: ProModeTimingOverrides
}

export function resolveCollaborativeProMode(
  request: { contextOwner?: string; proModeModelId?: string },
  provider: Provider,
  model: Model,
  endpointType: EndpointType | undefined
) {
  if (request.contextOwner === 'caller' || request.proModeModelId !== model.id) return undefined
  const mode = resolveProMode(provider, model, endpointType)
  return mode?.kind === 'collaborative' ? mode : undefined
}

function extractTrailingUserQuestion(messages: readonly UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'user') continue
    const text = msg.parts
      .filter((p): p is Extract<UIMessage['parts'][number], { type: 'text' }> => p.type === 'text')
      .map((p) => p.text.trim())
      .filter(Boolean)
      .join('\n\n')
    if (text) return text
  }
  return ''
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`
}

async function formatToolResultText(
  raw: unknown,
  targetTool: Tool,
  input: unknown,
  toolCallId: string
): Promise<string> {
  if (targetTool.toModelOutput) {
    const result = await targetTool.toModelOutput({ input, output: raw, toolCallId })
    if (result.type === 'text') return result.value
    if (result.type === 'error-text' || result.type === 'error-json') {
      throw new Error(result.type === 'error-text' ? result.value : JSON.stringify(result.value))
    }
    if (result.type === 'execution-denied') throw new Error(result.reason ?? 'Tool execution denied')
    if (result.type === 'content') {
      const texts = result.value.filter((item) => item.type === 'text')
      if (texts.length) return texts.map((item) => item.text).join('\n')
    }
    return JSON.stringify(result.value)
  }
  if (typeof raw === 'string') return raw
  if (raw && typeof raw === 'object' && 'content' in raw && Array.isArray((raw as { content: unknown[] }).content)) {
    const texts = (raw as { content: Array<{ type?: string; text?: string }> }).content
      .filter((c) => c?.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text!)
    if (texts.length > 0) return texts.join('\n')
  }
  try {
    return JSON.stringify(raw)
  } catch {
    return String(raw)
  }
}

function summarizeToolArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  if (typeof record.code === 'string') return record.code.replace(/\s+/g, ' ').slice(0, 80)
  if (typeof record.query === 'string') return record.query.slice(0, 80)
  return stableStringify(args).slice(0, 80)
}

function trackToolWaiter(waiters: Set<AbortSignal>, controller: AbortController, signal?: AbortSignal) {
  if (!signal) return
  const onAbort = () => {
    waiters.delete(signal)
    if (!waiters.size) controller.abort(signal.reason)
  }
  waiters.add(signal)
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return () => {
    waiters.delete(signal)
    signal.removeEventListener('abort', onAbort)
  }
}

export function createProModeStream(input: ProModeStreamInput): ReadableStream<UIMessageChunk> {
  const assistantMessageId = input.messageId ?? randomUUID()
  const reasoningPartId = `pro-summary-${assistantMessageId}`
  const userQuestion = extractTrailingUserQuestion(input.initialMessages)
  const overrides = input.coordinatorOverrides
  const mode = resolveProMode(input.provider, input.model, input.endpointType)
  const adapter = input.adapter ?? (mode?.kind === 'collaborative' ? mode.adapter : 'generic')
  const communicationMode = adapter === 'deepseek' ? 'inline' : isFunctionCallingModel(input.model) ? 'tools' : 'draft'

  const nativeConfig: NativeCoordinatorConfig = {
    userQuestion,
    communicationEnabled: overrides?.communicationEnabled ?? true,
    communicationMode,
    ...(overrides?.maxStepsPerRoute !== undefined && { maxStepsPerRoute: overrides.maxStepsPerRoute }),
    ...(overrides?.firstSummaryMs !== undefined && { firstSummaryMs: overrides.firstSummaryMs }),
    ...(overrides?.summaryIntervalMs !== undefined && { summaryIntervalMs: overrides.summaryIntervalMs }),
    ...(overrides?.interactionDebounceMs !== undefined && { interactionDebounceMs: overrides.interactionDebounceMs }),
    ...(overrides?.preemptAfterMs !== undefined && { preemptAfterMs: overrides.preemptAfterMs }),
    ...(overrides?.preemptMinChars !== undefined && { preemptMinChars: overrides.preemptMinChars }),
    ...(overrides?.minExploreMs !== undefined && { minExploreMs: overrides.minExploreMs }),
    ...(overrides?.maxExploreMs !== undefined && { maxExploreMs: overrides.maxExploreMs }),
    ...(overrides?.policy !== undefined && { policy: overrides.policy }),
    ...(overrides?.initialRoutes !== undefined && { initialRoutes: overrides.initialRoutes }),
    ...(overrides?.maxRoutes !== undefined && { maxRoutes: overrides.maxRoutes }),
    ...(overrides?.totalTokenBudget !== undefined && { totalTokenBudget: overrides.totalTokenBudget }),
    ...(overrides?.maxCostUsd !== undefined && { maxCostUsd: overrides.maxCostUsd }),
    ...(overrides?.independentExploreMs !== undefined && { independentExploreMs: overrides.independentExploreMs }),
    ...(overrides?.locale !== undefined && { locale: overrides.locale })
  }

  const coordinator: NativeProCoordinator = createNativeProCoordinator(nativeConfig)
  const locale = coordinator.locale()
  const claimGraphEnabled = coordinator.claimGraphEnabled()
  const communicationEnabled = coordinator.communicationEnabled()
  const wireModelId = input.model.apiModelId ?? input.model.id
  let outputController!: TransformStreamDefaultController<UIMessageChunk>
  const { readable, writable } = new TransformStream<UIMessageChunk, UIMessageChunk>({
    start(controller) {
      outputController = controller
    }
  })
  const writer = writable.getWriter()

  void (async () => {
    const activeStepControllers = new Map<string, AbortController>()
    const inflightExternalTools = new Map<
      string,
      {
        promise: Promise<string>
        controller: AbortController
        waiters: Set<AbortSignal>
      }
    >()
    const routeHistories = new Map<string, UIMessage[]>(
      coordinator.activeRouteLabels().map((label) => [label, input.initialMessages.slice()])
    )

    let cumulativeUsage: LanguageModelUsage = { ...ZERO_USAGE }
    let hasUsage = false
    let reasoningOpened = false
    let reasoningClosed = false
    let hasPublishedSummary = false
    let synthesisAnswerStarted = false
    let writerClosed = false
    const pendingTasks = new Set<Promise<void>>()

    let wakeLoop: (() => void) | undefined
    const notifyLoop = () => {
      wakeLoop?.()
      wakeLoop = undefined
    }

    const safeWrite = async (chunk: UIMessageChunk): Promise<void> => {
      if (writerClosed || input.signal.aborted) return
      try {
        await writer.write(chunk)
      } catch {
        writerClosed = true
      }
    }

    const thinkingTokens = new LiveThinkingTokens((chunk) => {
      void safeWrite(chunk)
    })
    const writeUsageSnapshot = () =>
      safeWrite({
        type: 'message-metadata',
        messageMetadata: { stats: usageToStats(cumulativeUsage) }
      })

    const recordStepUsage = (stepUsage: LanguageModelUsage | undefined, modelLabel = wireModelId) => {
      if (!stepUsage) return
      cumulativeUsage = mergeUsage(cumulativeUsage, stepUsage)
      hasUsage = true
      void writeUsageSnapshot()
      if (!coordinator.isCancelled() && !input.signal.aborted) {
        const inputTotal = stepUsage.inputTokens ?? 0
        const outputTotal = stepUsage.outputTokens ?? 0
        const reasoningTotal = stepUsage.outputTokenDetails?.reasoningTokens ?? 0
        const cacheRead = stepUsage.inputTokenDetails?.cacheReadTokens ?? 0
        const cacheWrite = stepUsage.inputTokenDetails?.cacheWriteTokens ?? 0
        const budgetActions = coordinator.recordUsage(
          modelLabel,
          inputTotal,
          outputTotal,
          reasoningTotal,
          cacheRead,
          cacheWrite,
          performance.now()
        )
        if (budgetActions.length > 0) dispatchActions(budgetActions)
      }
    }

    const openReasoningIfNeeded = async () => {
      if (reasoningOpened) return
      reasoningOpened = true
      await safeWrite({
        type: 'reasoning-start',
        id: reasoningPartId,
        providerMetadata: { cherry: { reasoningKind: 'summary' } }
      })
    }

    const closeReasoningIfNeeded = async () => {
      if (!reasoningOpened || reasoningClosed) return
      reasoningClosed = true
      await safeWrite({
        type: 'reasoning-end',
        id: reasoningPartId,
        providerMetadata: { cherry: { reasoningKind: 'summary' } }
      })
    }

    const abortAllChildren = (reason?: unknown) => {
      coordinator.cancel()
      thinkingTokens.dispose()
      for (const controller of activeStepControllers.values()) {
        controller.abort(reason)
      }
      activeStepControllers.clear()
      notifyLoop()
    }

    const onOuterAbort = () => {
      abortAllChildren(input.signal.reason)
      if (!writerClosed) {
        writerClosed = true
        try {
          outputController.terminate()
        } catch {
          // Stream may already be cancelled by consumer.
        }
      }
    }

    if (input.signal.aborted) {
      onOuterAbort()
      await writer.close().catch(() => {})
      return
    }
    input.signal.addEventListener('abort', onOuterAbort, { once: true })

    let fatalFailure: unknown
    let synthesisFinishReason: FinishReason | undefined
    let turnCompleted = false

    const buildSilentToolsForRoute = (routeId: string, stepIndex: number, onCandidateAccepted: () => void): ToolSet => {
      const wrapped: ToolSet = {}
      if (input.tools) {
        for (const [toolName, entryTool] of Object.entries(input.tools)) {
          // Skip tools requiring interactive approval so Pro runs remain silent and non-blocking.
          if (entryTool.needsApproval !== undefined && entryTool.needsApproval !== false) continue
          if (typeof entryTool.execute !== 'function') continue

          const executeOriginal = entryTool.execute
          wrapped[toolName] = tool({
            description: entryTool.description,
            inputSchema: entryTool.inputSchema,
            ...(entryTool.providerOptions !== undefined && { providerOptions: entryTool.providerOptions }),
            needsApproval: false,
            execute: async (args: unknown, execOptions) => {
              const canonical = stableStringify(args)
              const resolution = coordinator.resolveToolCall(routeId, stepIndex, toolName, canonical)
              if (resolution.kind === 'cached') {
                return resolution.output ?? ''
              }
              const dedupKey = resolution.dedupKey
              const callerSignal = execOptions?.abortSignal

              if (resolution.kind === 'inflight' && dedupKey) {
                const entry = inflightExternalTools.get(dedupKey)
                if (!entry) {
                  coordinator.releaseInflightTool(routeId, undefined, false)
                  throw new Error(`Missing in-flight execution for ${toolName}`)
                }
                const releaseWaiter = trackToolWaiter(entry.waiters, entry.controller, callerSignal)
                try {
                  const shared = await entry.promise
                  const appendix = coordinator.drainRouteInboxAppendix(routeId)
                  return appendix ? `${shared}\n\n${appendix}` : shared
                } finally {
                  releaseWaiter?.()
                  coordinator.releaseInflightTool(routeId, undefined, false)
                  notifyLoop()
                }
              }

              const flightController = new AbortController()
              const waiters = new Set<AbortSignal>()
              const onOuterFlightAbort = () => flightController.abort(input.signal.reason)
              input.signal.addEventListener('abort', onOuterFlightAbort, { once: true })
              const releaseWaiter = trackToolWaiter(waiters, flightController, callerSignal)

              const runPromise = (async () => {
                try {
                  const rawResult = await executeOriginal(args as never, {
                    ...execOptions,
                    abortSignal: flightController.signal
                  })
                  const textResult = await formatToolResultText(rawResult, entryTool, args, execOptions.toolCallId)
                  return coordinator.completeExternalTool(
                    routeId,
                    dedupKey ?? '',
                    toolName,
                    summarizeToolArgs(args),
                    textResult,
                    false,
                    performance.now()
                  )
                } catch (err) {
                  if (flightController.signal.aborted || input.signal.aborted || coordinator.isCancelled()) {
                    coordinator.releaseInflightTool(routeId, dedupKey, true)
                    throw err
                  }
                  const message = err instanceof Error ? err.message : String(err)
                  coordinator.completeExternalTool(
                    routeId,
                    dedupKey ?? '',
                    toolName,
                    summarizeToolArgs(args),
                    message,
                    true,
                    performance.now()
                  )
                  throw err
                } finally {
                  releaseWaiter?.()
                  input.signal.removeEventListener('abort', onOuterFlightAbort)
                  if (dedupKey) inflightExternalTools.delete(dedupKey)
                  notifyLoop()
                }
              })()

              if (dedupKey) {
                inflightExternalTools.set(dedupKey, {
                  promise: runPromise,
                  controller: flightController,
                  waiters
                })
              }
              const formatted = await runPromise
              const appendix = coordinator.drainRouteInboxAppendix(routeId)
              return appendix ? `${formatted}\n\n${appendix}` : formatted
            }
          })
        }
      }

      const isZh = locale === 'zh'
      const activeRoutesHint = coordinator.activeRouteLabels().join(', ')
      if (communicationEnabled) {
        wrapped.check_peers = tool({
          description: isZh
            ? '查看各路公共近况栏、读取本路收件箱中的同伴消息，并查看共享工具验算结果。'
            : 'Inspect the shared status board across routes, read unread peer messages in your inbox, and view shared verification tool results.',
          inputSchema: z.object({
            route: z
              .string()
              .trim()
              .min(1)
              .optional()
              .describe(
                isZh ? `可选：仅查看指定路线（${activeRoutesHint}）` : `Optional route label (${activeRoutesHint})`
              )
          }),
          execute: async (args) => {
            const res = coordinator.resolveToolCall(routeId, stepIndex, 'check_peers', stableStringify(args))
            return res.output ?? ''
          }
        })
        if (communicationMode === 'tools') {
          wrapped.update_peer_status = tool({
            description: isZh
              ? '更新当前路线的研究方向与已核查条件。'
              : 'Post your current approach and verified conditions to the shared status board.',
            inputSchema: z.object({ text: z.string().trim().min(1) }),
            execute: async ({ text }) => coordinator.updatePeerStatus(routeId, stepIndex, text)
          })
          wrapped.send_peer_message = tool({
            description: isZh
              ? '向其他推理路线发送具体的反例、核查问题或依据。'
              : 'Send a concrete counterexample, verification question, or piece of evidence to other exploration routes.',
            inputSchema: z.object({
              to: z
                .string()
                .trim()
                .min(1)
                .describe(
                  isZh ? `目标路线（${activeRoutesHint} 或 all）` : `Target route (${activeRoutesHint} or all)`
                ),
              kind: z.enum(['counterexample', 'question', 'evidence']),
              body: z.string().trim().min(1)
            }),
            execute: async ({ to, kind, body }) => {
              const result = coordinator.sendPeerMessage(routeId, stepIndex, to, kind, body, performance.now())
              dispatchActions(result.actions)
              return result.output
            }
          })
        }
      }

      if (claimGraphEnabled) {
        wrapped.propose_claim = tool({
          description: isZh
            ? '向全局命题图登记关键命题或引理（相近命题自动合并，卡点引理可设 blocking=true 供调度器评估动态增派路线）。'
            : 'Register a key claim or lemma in the global claim graph (near-duplicates merge; set blocking=true on hard lemmas so the scheduler may allocate an extra route).',
          inputSchema: z.object({
            statement: z.string().trim().min(1),
            depends_on: z.array(z.string().trim().min(1)).optional(),
            blocking: z.boolean().optional(),
            evidence: z.string().optional(),
            verifier_ref: z.string().optional()
          }),
          execute: async (args) => {
            const res = coordinator.proposeClaim(
              routeId,
              stepIndex,
              args.statement,
              args.depends_on,
              args.blocking,
              args.evidence,
              args.verifier_ref,
              performance.now()
            )
            dispatchActions(res.actions)
            return res.output
          }
        })
        wrapped.refute_claim = tool({
          description: isZh
            ? '用具体反例或验算结果证伪指定命题，自动标脏下游依赖命题并通知受影响路线。'
            : 'Refute an existing claim with a concrete counterexample or verifier result; downstream dependent claims are marked stale automatically.',
          inputSchema: z.object({
            claim_id: z.string().trim().min(1),
            counterexample: z.string().trim().min(1),
            verifier_ref: z.string().optional()
          }),
          execute: async (args) => {
            const res = coordinator.refuteClaim(
              routeId,
              stepIndex,
              args.claim_id,
              args.counterexample,
              args.verifier_ref,
              performance.now()
            )
            dispatchActions(res.actions)
            return res.output
          }
        })
        wrapped.query_graph = tool({
          description: isZh ? '查询全局命题与证据图的当前状态。' : 'Inspect the global claim & evidence graph.',
          inputSchema: z.object({
            filter: z.enum(['all', 'active', 'blocking', 'verified', 'refuted', 'stale']).optional()
          }),
          execute: async (args) => {
            const res = coordinator.resolveToolCall(routeId, stepIndex, 'query_graph', stableStringify(args))
            return res.output ?? ''
          }
        })
      }

      wrapped.submit_candidate = tool({
        description: isZh
          ? '提交本路经过推导与边界核查后的候选结论及核心依据。'
          : "Submit this route's candidate conclusion and core supporting evidence after verification.",
        inputSchema: z.object({
          answer: z
            .string()
            .min(1)
            .describe(isZh ? '候选最终结论与必要条件说明' : 'Candidate final answer'),
          evidence: z
            .string()
            .optional()
            .describe(isZh ? '关键推导步骤、取等点或反例验证' : 'Key supporting evidence'),
          confidence: z
            .enum(['high', 'medium', 'low'])
            .optional()
            .describe(isZh ? '结论把握程度' : 'Confidence level')
        }),
        execute: async (args) => {
          const res = coordinator.resolveToolCall(routeId, stepIndex, 'submit_candidate', stableStringify(args))
          const out = res.output ?? ''
          if (res.candidateAccepted === true) {
            onCandidateAccepted()
          }
          return out
        }
      })

      return wrapped
    }

    const trackTask = (promise: Promise<void>) => {
      const tracked = promise.finally(() => {
        pendingTasks.delete(tracked)
        notifyLoop()
      })
      pendingTasks.add(tracked)
    }

    const dispatchActions = (actions: readonly NativeCoordinatorAction[]) => {
      for (const action of actions) {
        if (coordinator.isCancelled() || input.signal.aborted) return
        switch (action.kind) {
          case 'spawn_route': {
            if (action.routeId && !routeHistories.has(action.routeId)) {
              routeHistories.set(action.routeId, input.initialMessages.slice())
            }
            break
          }
          case 'abort_step': {
            if (action.routeId !== undefined && action.stepIndex !== undefined) {
              const key = `${action.routeId}:${action.stepIndex}`
              const ctrl = activeStepControllers.get(key)
              activeStepControllers.delete(key)
              ctrl?.abort(action.reason ?? 'coordinator_abort')
            }
            break
          }
          case 'start_step': {
            if (action.routeId !== undefined && action.stepIndex !== undefined) {
              trackTask(runRouteStep(action.routeId, action.stepIndex, action.prompt))
            }
            break
          }
          case 'run_summary': {
            if (action.summarySeq !== undefined && action.prompt) {
              trackTask(runSummaryStep(action.summarySeq, action.prompt))
            }
            break
          }
          case 'start_synthesis': {
            if (action.prompt) {
              trackTask(runSynthesisStep(action.prompt))
            }
            break
          }
          case 'fail': {
            fatalFailure = new Error(action.reason ?? 'Pro mode execution failed')
            turnCompleted = true
            notifyLoop()
            break
          }
          case 'finish': {
            turnCompleted = true
            notifyLoop()
            break
          }
        }
      }
    }

    const sharedRouteSystem = [input.system, coordinator.sharedSystemPrompt()].filter(Boolean).join('\n\n')

    async function runRouteStep(routeId: string, stepIndex: number, continuationPrompt?: string): Promise<void> {
      const stepKey = `${routeId}:${stepIndex}`
      const stepController = new AbortController()
      activeStepControllers.set(stepKey, stepController)

      const history = (routeHistories.get(routeId) ?? input.initialMessages).slice()
      if (continuationPrompt) {
        history.push({
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: continuationPrompt }]
        })
      }

      let candidateAccepted = false
      const routeTools =
        communicationMode === 'draft'
          ? undefined
          : buildSilentToolsForRoute(routeId, stepIndex, () => {
              candidateAccepted = true
            })

      const routeAgent = new Agent({
        endpointType: input.endpointType,
        providerId: input.sdkConfig.providerId,
        providerSettings: input.sdkConfig.providerSettings,
        modelId: input.sdkConfig.modelId,
        errorContext: { providerId: input.provider.id, modelId: input.model.apiModelId ?? input.model.id },
        plugins: input.plugins,
        wrapModel: input.wrapModel,
        tools: routeTools,
        system: sharedRouteSystem,
        options: {
          ...input.options,
          activeTools: routeTools ? Object.keys(routeTools) : undefined,
          stopWhen: [stepCountIs(8), () => candidateAccepted]
        },
        hookParts: [
          ...(input.createRouteHookParts ? input.createRouteHookParts() : input.hookParts),
          {
            onStepFinish: (step) => {
              recordStepUsage(step.usage)
            }
          }
        ],
        mediaCapabilities: input.mediaCapabilities,
        toolResultMediaCapabilities: input.toolResultMediaCapabilities
      })

      let reasoningBuffer = ''
      let lastFlushAt = performance.now()
      let flushTimer: ReturnType<typeof setTimeout> | undefined
      let collectedText = ''
      let latestAssistantMessage: UIMessage | undefined

      const clearFlushTimer = () => {
        if (flushTimer !== undefined) {
          clearTimeout(flushTimer)
          flushTimer = undefined
        }
      }

      const flushReasoning = () => {
        clearFlushTimer()
        if (!reasoningBuffer) return
        const chunk = reasoningBuffer
        reasoningBuffer = ''
        lastFlushAt = performance.now()
        const nextActions = coordinator.pushReasoningBatch(routeId, stepIndex, chunk, lastFlushAt)
        if (nextActions.length > 0) dispatchActions(nextActions)
      }

      const scheduleReasoningFlush = () => {
        if (flushTimer !== undefined) return
        flushTimer = setTimeout(flushReasoning, REASONING_BATCH_MS)
        flushTimer.unref?.()
      }

      try {
        const uiChunkStream = routeAgent.stream(history, stepController.signal, {
          counter: thinkingTokens,
          scope: communicationMode === 'draft' ? 'draft' : 'private'
        })
        const [forScan, forHistory] = uiChunkStream.tee()

        const historyTask = (async () => {
          const accReader = readUIMessageStream({ stream: forHistory, onError: () => {} }).getReader()
          try {
            while (true) {
              const { done, value } = await accReader.read()
              if (done) break
              latestAssistantMessage = value
            }
          } catch {
            // Aborted or errored route streams settle on the scan branch.
          } finally {
            accReader.releaseLock()
          }
        })()

        let currentTurnText = ''
        const reader = forScan.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (
              (value.type === 'reasoning-delta' && communicationMode !== 'draft') ||
              (value.type === 'text-delta' && communicationMode === 'draft')
            ) {
              reasoningBuffer += value.delta
              const now = performance.now()
              if (reasoningBuffer.length >= REASONING_BATCH_CHARS || now - lastFlushAt >= REASONING_BATCH_MS) {
                flushReasoning()
              } else {
                scheduleReasoningFlush()
              }
            } else if (value.type === 'text-start') {
              currentTurnText = ''
            } else if (value.type === 'text-delta') {
              currentTurnText += value.delta
            } else if (value.type === 'text-end') {
              if (currentTurnText.trim()) collectedText = currentTurnText
            }
          }
          if (currentTurnText.trim()) collectedText = currentTurnText
        } finally {
          clearFlushTimer()
          reader.releaseLock()
        }
        await historyTask

        flushReasoning()
        activeStepControllers.delete(stepKey)

        // Single-state-owner guard: never let an aborted or preempted step overwrite a newer step's history.
        if (
          stepController.signal.aborted ||
          coordinator.isCancelled() ||
          input.signal.aborted ||
          !coordinator.isActiveStep(routeId, stepIndex)
        ) {
          return
        }

        if (latestAssistantMessage) {
          routeHistories.set(routeId, [...history, latestAssistantMessage])
        } else {
          routeHistories.set(routeId, history)
        }

        const nextActions = coordinator.completeRouteStep(routeId, stepIndex, collectedText, performance.now())
        if (nextActions.length > 0) dispatchActions(nextActions)
      } catch (err) {
        flushReasoning()
        activeStepControllers.delete(stepKey)
        if (
          stepController.signal.aborted ||
          coordinator.isCancelled() ||
          input.signal.aborted ||
          !coordinator.isActiveStep(routeId, stepIndex)
        ) {
          return
        }
        const message = serializeError(err).message ?? (err instanceof Error ? err.message : String(err))
        logger.warn('Pro mode route failed', { routeId, stepIndex, message })
        const nextActions = coordinator.failRouteStep(routeId, stepIndex, message, performance.now())
        if (nextActions.length > 0) dispatchActions(nextActions)
      }
    }

    async function runSummaryStep(summarySeq: number, prompt: string): Promise<void> {
      const summaryKey = `summary:${summarySeq}`
      let summaryText = ''
      if (input.generateSummary) {
        const summaryController = new AbortController()
        const { signal } = summaryController
        const { promise: interrupted, resolve } = Promise.withResolvers<void>()
        const settleInterrupted = () => resolve()
        activeStepControllers.set(summaryKey, summaryController)
        signal.addEventListener('abort', settleInterrupted, { once: true })
        const deadline = setTimeout(() => {
          logger.warn('Pro mode summary generation timed out', { summarySeq })
          summaryController.abort(new DOMException('Pro summary timed out', 'TimeoutError'))
        }, overrides?.summaryTimeoutMs ?? UTILITY_MODEL_TIMEOUT_MS)
        deadline.unref()

        try {
          const result = await Promise.race([input.generateSummary(prompt, signal), interrupted])
          if (result && !signal.aborted) {
            recordStepUsage(result.usage)
            summaryText = result.text
          }
        } catch (err) {
          if (!signal.aborted) logger.warn('Pro mode summary generation failed', { summarySeq, err })
        } finally {
          clearTimeout(deadline)
          signal.removeEventListener('abort', settleInterrupted)
          activeStepControllers.delete(summaryKey)
        }
      }
      if (coordinator.isCancelled() || input.signal.aborted) return
      const sectionText = summaryText
        .trim()
        .replace(/^[^\r\n]+/, (line, _offset, section: string) =>
          separateProSummaryHeading(line, line.length < section.length)
        )
      const result = coordinator.completeSummary(summarySeq, sectionText, performance.now())
      const fallbackSummary = () => {
        if (locale === 'en') {
          return '**Cross-checking Constraints**\n\nVerifying key boundary conditions and candidate derivations.'
        }
        try {
          return t('ai.pro_mode.summary_unavailable')
        } catch {
          return '**交叉核对约束条件**\n\n正在核实关键边界条件与候选推演结果。'
        }
      }
      const section = result.markdown ?? (result.unavailableInteractionKind ? fallbackSummary() : undefined)
      if (section) {
        const delta = hasPublishedSummary ? '\n\n' + section : section
        hasPublishedSummary = true
        await Promise.all([openReasoningIfNeeded(), safeWrite({ type: 'reasoning-delta', id: reasoningPartId, delta })])
      }
      dispatchActions(coordinator.pollNextActions(performance.now()))
    }

    async function runSynthesisStep(synthesisPrompt: string): Promise<void> {
      const synthKey = 'synthesis:final'
      const synthController = new AbortController()
      activeStepControllers.set(synthKey, synthController)

      const synthesisMessages: UIMessage[] = [
        ...input.initialMessages,
        {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: synthesisPrompt }]
        }
      ]

      const synthBaseOptions = omit(input.options, ['toolChoice', 'activeTools'])
      const synthAgent = new Agent({
        endpointType: input.endpointType,
        providerId: input.sdkConfig.providerId,
        providerSettings: input.sdkConfig.providerSettings,
        modelId: input.sdkConfig.modelId,
        errorContext: { providerId: input.provider.id, modelId: input.model.apiModelId ?? input.model.id },
        plugins: input.plugins,
        wrapModel: input.wrapModel,
        system: input.system,
        options: {
          ...synthBaseOptions,
          stopWhen: stepCountIs(1)
        },
        hookParts: [
          ...(input.createSynthesisHookParts ? input.createSynthesisHookParts() : input.hookParts),
          {
            onStepFinish: (step) => {
              recordStepUsage(step.usage)
            }
          }
        ],
        mediaCapabilities: input.mediaCapabilities,
        toolResultMediaCapabilities: input.toolResultMediaCapabilities
      })

      try {
        const stream = synthAgent.stream(synthesisMessages, synthController.signal, {
          counter: thinkingTokens,
          scope: 'synthesis'
        })
        const reader = stream.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (synthController.signal.aborted || input.signal.aborted) break
            if (value.type === 'finish') synthesisFinishReason = value.finishReason
            if (value.type === 'error') {
              const error = new Error(value.errorText)
              await reader.cancel(error)
              throw error
            }
            if (value.type === 'text-start') {
              await closeReasoningIfNeeded()
            }
            if (!synthesisAnswerStarted && value.type === 'text-delta' && value.delta.trim()) {
              synthesisAnswerStarted = true
              await closeReasoningIfNeeded()
            }
            if (
              value.type === 'text-start' ||
              value.type === 'text-delta' ||
              value.type === 'text-end' ||
              value.type === 'source-url' ||
              value.type === 'source-document'
            ) {
              await safeWrite(value)
            }
          }
        } finally {
          reader.releaseLock()
        }
        if (synthController.signal.aborted || coordinator.isCancelled() || input.signal.aborted) return

        if (!synthesisAnswerStarted) {
          if (synthesisFinishReason === 'length') {
            throw Object.assign(new Error('The response reached its output token limit before finishing.'), {
              finishReason: synthesisFinishReason,
              reason: 'output-truncated',
              i18nKey: 'output_token_limit_reached'
            })
          }
          throw Object.assign(new Error('The model returned no final response.'), {
            finishReason: synthesisFinishReason,
            i18nKey: 'no_response'
          })
        }
        if (!synthesisFinishReason || synthesisFinishReason === 'error') {
          throw Object.assign(new Error('The model interrupted the final response.'), {
            finishReason: synthesisFinishReason
          })
        }

        const doneAction = coordinator.completeSynthesis()
        dispatchActions([doneAction])
      } catch (err) {
        if (synthController.signal.aborted || coordinator.isCancelled() || input.signal.aborted) {
          return
        }
        fatalFailure = err
        turnCompleted = true
        notifyLoop()
      } finally {
        activeStepControllers.delete(synthKey)
      }
    }

    try {
      await safeWrite({ type: 'start', messageId: assistantMessageId })
      await safeWrite({ type: 'start-step' })

      dispatchActions(coordinator.pollNextActions(performance.now()))

      const ticker = setInterval(() => {
        if (coordinator.isCancelled() || input.signal.aborted) return
        const tickActions = coordinator.pollNextActions(performance.now())
        if (tickActions.length > 0) dispatchActions(tickActions)
      }, COORDINATOR_TICK_MS)
      ticker.unref?.()

      try {
        while (!turnCompleted && !input.signal.aborted && !coordinator.isCancelled()) {
          await new Promise<void>((resolve) => {
            wakeLoop = resolve
          })
        }
      } finally {
        clearInterval(ticker)
      }

      if (input.signal.aborted || coordinator.isCancelled()) {
        await Promise.allSettled([...pendingTasks])
        return
      }

      if (fatalFailure) {
        abortAllChildren(fatalFailure)
        await Promise.allSettled([...pendingTasks])
        if (hasUsage) await writeUsageSnapshot()
        writerClosed = true
        await writer.abort(fatalFailure).catch(() => {})
        return
      }

      await Promise.allSettled([...pendingTasks])
      const thinking = thinkingTokens.finish()
      await closeReasoningIfNeeded()
      if (hasUsage) await writeUsageSnapshot()
      await safeWrite({ type: 'finish-step' })
      await safeWrite({
        type: 'finish',
        finishReason: synthesisFinishReason,
        ...(thinking && { messageMetadata: { thinkingTokens: thinking } })
      })
      writerClosed = true
      await writer.close().catch(() => {})
    } catch (err) {
      abortAllChildren(err)
      if (!writerClosed) {
        writerClosed = true
        await writer.abort(err).catch(() => {})
      }
    } finally {
      thinkingTokens.dispose()
      input.signal.removeEventListener('abort', onOuterAbort)
      await input
        .disposeTurnResources?.()
        .catch((error) => logger.warn('Failed to release Pro turn resources', { error }))
    }
  })()

  return readable
}
