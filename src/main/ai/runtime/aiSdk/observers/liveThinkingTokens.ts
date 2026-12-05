import type { LanguageModelUsage, TextStreamPart, ToolSet, UIMessageChunk } from 'ai'

import type { ThinkingTokenCount } from '@shared/data/types/message'

import { tokenxTokenizer } from '../../../tokens/textTokenizer'

const SAMPLE_INTERVAL_MS = 125

function providerReasoningTokens(usage: LanguageModelUsage): number | undefined {
  const count = usage.outputTokenDetails?.reasoningTokens
  if (count !== 0 || !usage.raw) return count

  // 部分 SDK 会把供应商省略的思考用量规范化为 0。
  const raw = usage.raw
  if ('completion_tokens' in raw || 'output_tokens' in raw) {
    const details = raw.completion_tokens_details ?? raw.output_tokens_details
    return details && typeof details === 'object' && 'reasoning_tokens' in details && details.reasoning_tokens === 0
      ? 0
      : undefined
  }
  if ('promptTokenCount' in raw || 'candidatesTokenCount' in raw) {
    return raw.thoughtsTokenCount === 0 ? 0 : undefined
  }
  return count
}

export type ThinkingStreamScope = 'ordinary' | 'private' | 'draft' | 'synthesis'

interface ThinkingStep {
  included: boolean
  pending: string
  tokens: number
  afterPreamble?: string
  ignoredReasoning: boolean
}

export class LiveThinkingTokens {
  private readonly steps = new Map<symbol, ThinkingStep>()
  private completedEstimate: number
  private completedReported = 0
  private reportMatchesInterval = true
  private hasReported = false
  private publishedCount: number
  private nextSampleAt = 0
  private timer?: ReturnType<typeof setTimeout>
  private frozen = false
  private closed = false

  constructor(
    private readonly write: (chunk: UIMessageChunk) => void,
    seed?: ThinkingTokenCount
  ) {
    this.completedEstimate = seed?.count ?? 0
    this.publishedCount = this.completedEstimate
    if (seed) {
      this.reportMatchesInterval = !seed.estimated
      this.hasReported = !seed.estimated
      this.completedReported = seed.estimated ? 0 : seed.count
    }
  }

  observe(source: symbol, scope: ThinkingStreamScope, part: TextStreamPart<ToolSet>): void {
    if (this.closed) return
    switch (part.type) {
      case 'start-step':
        this.step(source)
        break
      case 'reasoning-delta':
        if (part.text) this.append(this.step(source), part.text)
        break
      case 'text-delta':
        if (!part.text.trim()) break
        if (scope === 'draft') {
          const step = this.step(source)
          if (step.included && !this.frozen) this.reportMatchesInterval = false
          this.append(step, part.text)
        } else if (scope === 'synthesis') {
          this.freeze()
        } else if (scope === 'ordinary') {
          const step = this.step(source)
          if (step.included && step.afterPreamble === undefined) {
            step.afterPreamble = ''
            this.publishEstimate()
          }
        }
        break
      case 'tool-input-start':
      case 'tool-call':
        if (scope === 'ordinary') this.resumeAfterPreamble(this.steps.get(source))
        break
      case 'finish-step':
        if (scope === 'ordinary') {
          const step = this.steps.get(source)
          if (part.finishReason === 'tool-calls') this.resumeAfterPreamble(step)
          else if (step?.afterPreamble !== undefined) this.freeze()
        }
        this.complete(source, providerReasoningTokens(part.usage))
        break
    }
  }

  complete(source: symbol, reportedTokens?: number): void {
    const step = this.steps.get(source)
    this.steps.delete(source)
    if (this.closed || !step?.included) return
    const estimate = step.tokens + tokenxTokenizer.count(step.pending)
    this.completedEstimate += estimate
    if (reportedTokens === undefined || step.ignoredReasoning || step.afterPreamble?.trim()) {
      this.reportMatchesInterval = false
    } else {
      this.hasReported = true
      this.completedReported += reportedTokens
    }
  }

  finish(): ThinkingTokenCount | undefined {
    this.freeze()
    const result =
      this.reportMatchesInterval && this.hasReported
        ? { count: this.completedReported, estimated: false }
        : this.publishedCount > 0 || this.hasReported
          ? { count: this.publishedCount, estimated: true }
          : undefined
    this.dispose()
    return result
  }

  dispose(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.steps.clear()
  }

  private step(source: symbol): ThinkingStep {
    const current = this.steps.get(source)
    if (current) return current
    const next = { included: !this.frozen, pending: '', tokens: 0, ignoredReasoning: false }
    this.steps.set(source, next)
    return next
  }

  private append(step: ThinkingStep, delta: string): void {
    if (this.frozen) {
      step.ignoredReasoning ||= Boolean(delta.trim())
      return
    }
    if (step.afterPreamble !== undefined) {
      step.afterPreamble += delta
      return
    }
    step.pending += delta
    this.scheduleSample()
  }

  private resumeAfterPreamble(step: ThinkingStep | undefined): void {
    if (step?.afterPreamble === undefined) return
    step.pending += step.afterPreamble
    step.afterPreamble = undefined
    if (step.pending) this.scheduleSample()
  }

  private freeze(): void {
    if (this.frozen) return
    this.frozen = true
    this.publishEstimate()
  }

  private publishEstimate(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.nextSampleAt = performance.now() + SAMPLE_INTERVAL_MS
    let observed = this.completedEstimate
    for (const step of this.steps.values()) {
      step.tokens += tokenxTokenizer.count(step.pending)
      step.pending = ''
      observed += step.tokens
    }
    if (observed > this.publishedCount) {
      this.publishedCount = observed
      this.write({
        type: 'message-metadata',
        messageMetadata: { thinkingTokens: { count: observed, estimated: true } }
      })
    }
  }

  private scheduleSample(): void {
    if (this.frozen || this.timer !== undefined) return
    this.timer = setTimeout(() => this.publishEstimate(), Math.max(0, this.nextSampleAt - performance.now()))
    this.timer.unref?.()
  }
}
