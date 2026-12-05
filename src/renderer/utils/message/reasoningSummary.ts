import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { estimateTokenCount } from 'tokenx'

import type { ReasoningUIPart } from '@shared/data/types/message'
import { separateProSummaryHeading } from '@shared/utils/proSummaryHeading'

const legacyTokenEstimates = new WeakMap<ReasoningUIPart, number>()
const summaryMarkdown = new MarkdownIt()
const proDisplayText = new WeakMap<ReasoningUIPart, string>()

function restoreProSummaryHeadings(part: ReasoningUIPart): string {
  const cached = proDisplayText.get(part)
  if (cached !== undefined) return cached
  const lines = part.text.split('\n')
  const repairs = new Map<number, string>()
  lines.forEach((line, index) => {
    if (line.startsWith('**')) {
      const repaired = separateProSummaryHeading(line)
      if (repaired !== line) repairs.set(index, repaired)
    }
  })
  if (repairs.size) {
    const tokens: Token[] = []
    summaryMarkdown.block.parse(part.text, summaryMarkdown, {}, tokens)
    for (const token of tokens) {
      if (token.type !== 'paragraph_open' || token.level !== 0 || !token.map) continue
      const start = token.map[0]
      const repaired = repairs.get(start)
      if (repaired) {
        let next = start + 1
        while (next < lines.length && !lines[next].trim()) next++
        const hasSeparateBody = next < lines.length && !lines[next].startsWith('**')
        lines[start] = hasSeparateBody ? separateProSummaryHeading(lines[start], true) : repaired
      }
    }
  }
  const text = repairs.size ? lines.join('\n') : part.text
  proDisplayText.set(part, text)
  return text
}

export function estimateOriginalReasoningTokens(part: ReasoningUIPart): number {
  const cached = legacyTokenEstimates.get(part)
  if (cached !== undefined) return cached

  const metadata = part.providerMetadata
  const details = metadata?.openrouter?.reasoning_details
  const summary =
    metadata?.cherry?.reasoningKind === 'summary' ||
    Object.values(metadata ?? {}).some((provider) => provider?.rawReasoningContent === false) ||
    (typeof metadata?.openai?.itemId === 'string' && metadata.openai.rawReasoningContent !== true) ||
    (Array.isArray(details) &&
      details.some(
        (detail) =>
          detail && typeof detail === 'object' && !Array.isArray(detail) && detail.type === 'reasoning.summary'
      ))
  const count = !summary && part.text.trim() ? estimateTokenCount(part.text) : 0
  legacyTokenEstimates.set(part, count)
  return count
}

export function getReasoningDisplayText(part: ReasoningUIPart): string {
  const { text } = part
  if (part.providerMetadata?.cherry?.reasoningKind === 'summary') return restoreProSummaryHeadings(part)
  const details = part.providerMetadata?.openrouter?.reasoning_details
  if (!Array.isArray(details)) return text

  const sections: string[] = []
  let previousIndex: number | undefined
  let start = 0
  let offset = 0
  for (const detail of details) {
    if (!detail || typeof detail !== 'object' || Array.isArray(detail) || detail.type !== 'reasoning.summary') continue
    if (
      detail.format !== 'openai-responses-v1' ||
      typeof detail.index !== 'number' ||
      typeof detail.summary !== 'string'
    )
      return text
    // 旧记录将摘要直接拼接，只有片段与原文吻合时才能按编号恢复段落。
    if (!text.startsWith(detail.summary, offset)) return text
    if (previousIndex !== undefined && detail.index !== previousIndex) {
      sections.push(text.slice(start, offset))
      start = offset
    }
    previousIndex = detail.index
    offset += detail.summary.length
  }
  if (!sections.length || offset !== text.length) return text
  sections.push(text.slice(start))
  return sections.join('\n\n')
}
