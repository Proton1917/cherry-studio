import { createRequire } from 'node:module'

import * as z from 'zod'

import { application } from '@application'

export type ProReasoningPolicy = 'best_of_n' | 'fixed_peer' | 'adaptive'

export interface NativeCoordinatorConfig {
  userQuestion: string
  communicationEnabled?: boolean
  communicationMode?: 'inline' | 'tools' | 'draft'
  maxStepsPerRoute?: number
  firstSummaryMs?: number
  summaryIntervalMs?: number
  interactionDebounceMs?: number
  preemptAfterMs?: number
  preemptMinChars?: number
  minExploreMs?: number
  maxExploreMs?: number
  policy?: ProReasoningPolicy
  initialRoutes?: number
  maxRoutes?: number
  totalTokenBudget?: number
  maxCostUsd?: number
  independentExploreMs?: number
  locale?: 'zh' | 'en'
}

export interface NativeCoordinatorAction {
  kind: 'spawn_route' | 'start_step' | 'abort_step' | 'run_summary' | 'start_synthesis' | 'finish' | 'fail'
  routeId?: string
  stepIndex?: number
  summarySeq?: number
  prompt?: string
  reason?: string
  claimId?: string
}

export interface NativeToolResolution {
  kind: 'immediate' | 'cached' | 'inflight' | 'execute'
  dedupKey?: string
  output?: string
  candidateAccepted?: boolean
}

export interface NativeProCoordinator {
  sharedSystemPrompt(): string
  claimGraphEnabled(): boolean
  communicationEnabled(): boolean
  locale(): 'zh' | 'en'
  activeRouteLabels(): string[]
  isActiveStep(routeId: string, stepIndex: number): boolean
  recordUsage(
    model: string,
    inputTokens: number,
    outputTokens: number,
    reasoningTokens: number,
    cacheReadTokens: number,
    cacheWriteTokens: number,
    nowMs: number
  ): NativeCoordinatorAction[]
  proposeClaim(
    routeId: string,
    stepIndex: number,
    statement: string,
    dependsOn: string[] | undefined,
    blocking: boolean | undefined,
    evidence: string | undefined,
    verifierRef: string | undefined,
    nowMs: number
  ): { output: string; actions: NativeCoordinatorAction[] }
  refuteClaim(
    routeId: string,
    stepIndex: number,
    claimId: string,
    counterexample: string,
    verifierRef: string | undefined,
    nowMs: number
  ): { output: string; actions: NativeCoordinatorAction[] }
  cancel(): void
  isCancelled(): boolean
  pollNextActions(nowMs: number): NativeCoordinatorAction[]
  pushReasoningBatch(routeId: string, stepIndex: number, delta: string, nowMs: number): NativeCoordinatorAction[]
  updatePeerStatus(routeId: string, stepIndex: number, text: string): string
  sendPeerMessage(
    routeId: string,
    stepIndex: number,
    to: string,
    kind: string,
    body: string,
    nowMs: number
  ): { output: string; actions: NativeCoordinatorAction[] }
  resolveToolCall(routeId: string, stepIndex: number, toolName: string, canonicalArgs: string): NativeToolResolution
  completeExternalTool(
    routeId: string,
    dedupKey: string,
    toolName: string,
    argsPreview: string,
    rawOutput: string,
    isError: boolean,
    nowMs: number
  ): string
  releaseInflightTool(routeId: string, dedupKey: string | undefined, clearSlot: boolean): void
  drainRouteInboxAppendix(routeId: string): string
  completeRouteStep(routeId: string, stepIndex: number, finalText: string, nowMs: number): NativeCoordinatorAction[]
  failRouteStep(routeId: string, stepIndex: number, errorMessage: string, nowMs: number): NativeCoordinatorAction[]
  completeSummary(
    summarySeq: number,
    rawSummaryMarkdown: string,
    nowMs: number
  ): { markdown?: string; unavailableInteractionKind?: string }
  completeSynthesis(): NativeCoordinatorAction
}

type ProCoordinatorConstructor = new (config: NativeCoordinatorConfig) => NativeProCoordinator

const addonSchema = z.object({
  ProCoordinator: z.custom<ProCoordinatorConstructor>((value) => typeof value === 'function')
})

const nativeRequire = createRequire(import.meta.url)
let cachedAddon: z.infer<typeof addonSchema> | undefined

export function createNativeProCoordinator(config: NativeCoordinatorConfig): NativeProCoordinator {
  cachedAddon ??= addonSchema.parse(nativeRequire(application.getPath('feature.pro_mode.native_file')))
  return new cachedAddon.ProCoordinator(config)
}
