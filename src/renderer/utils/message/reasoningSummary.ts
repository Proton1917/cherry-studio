import type { ReasoningUIPart } from '@shared/data/types/message'

export function getReasoningDisplayText(part: ReasoningUIPart): string {
  const { text } = part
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
