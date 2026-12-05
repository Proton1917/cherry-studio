import { expect, it } from 'vitest'

import type { ReasoningUIPart } from '@shared/data/types/message'
import { separateProSummaryHeading } from '@shared/utils/proSummaryHeading'

import { estimateOriginalReasoningTokens, getReasoningDisplayText } from '../reasoningSummary'

const summaryTitle = '验算关键点确认代数误差'
const summaryBody = '三元映射雅可比行列式若恒为非零常数，需先逐项复核偏导与行列式展开。'
const summaryLine = `${summaryTitle}：${summaryBody}`
const splitSection = `**${summaryTitle}**\n\n${summaryBody}`

it('separates the title and prose of a one-line quick-model section before publication', () => {
  expect(separateProSummaryHeading(summaryLine)).toBe(splitSection)
  expect(separateProSummaryHeading(`**${summaryTitle}**${summaryBody}`)).toBe(splitSection)
})

it('retains a colon in an existing heading with a separate body', () => {
  const heading = '**First check: Jacobian determinant bounds**'
  const section = heading + '\n\nEvaluate the determinant at the origin.'
  expect(separateProSummaryHeading(heading, true)).toBe(heading)
  expect(
    getReasoningDisplayText({
      type: 'reasoning',
      text: section,
      providerMetadata: { cherry: { reasoningKind: 'summary' } }
    })
  ).toBe(section)
})

it('recovers a legacy Pro paragraph without changing a later correct heading, code sample, or ordinary reasoning', () => {
  const tail = '\n\n**线性项与碰撞点复核**\n\n正文。\n\n```md\n**' + summaryLine + '**\n```'
  const part: ReasoningUIPart = { type: 'reasoning', text: `**${summaryLine}**` + tail }
  expect(getReasoningDisplayText(part)).toBe(part.text)
  expect(getReasoningDisplayText({ ...part, providerMetadata: { cherry: { reasoningKind: 'summary' } } })).toBe(
    splitSection + tail
  )
})

const text = 'A short public account of the underlying reasoning.'

it.each<ReasoningUIPart['providerMetadata']>([
  { cherry: { reasoningKind: 'summary' } },
  { openai: { itemId: 'rs_01' } },
  { relay: { itemId: 'rs_01', rawReasoningContent: false } },
  { openrouter: { reasoning_details: [{ type: 'reasoning.summary', summary: text }] } }
])('excludes reader-facing reasoning summaries from legacy estimates (%j)', (providerMetadata) => {
  expect(estimateOriginalReasoningTokens({ type: 'reasoning', text, providerMetadata })).toBe(0)
})

it('estimates original reasoning explicitly marked as raw by Responses', () => {
  const part: ReasoningUIPart = {
    type: 'reasoning',
    text: 'Differentiate the numerator, then compare the critical points.',
    providerMetadata: { openai: { itemId: 'rs_01', rawReasoningContent: true } }
  }
  expect(estimateOriginalReasoningTokens(part)).toBeGreaterThan(0)
})
