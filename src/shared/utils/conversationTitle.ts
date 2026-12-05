import type { RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'

import { clampSurrogateBoundary } from './text'

const FIRST_USER_MESSAGE_TITLE_MAX_LENGTH = 50

function titleText(node: RootContent): string {
  // 旧标题已将换行折成空格，“**解：**设…” 中的中文标点会让 CommonMark 保留星号。
  if (node.type === 'text') return node.value.replace(/\*\*([^*\n]+[：，。；！？])\*\*(?=\p{Script=Han})/gu, '$1')
  if ('value' in node) return node.value
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? ''
  if ('children' in node) return node.children.map(titleText).join('')
  return ' '
}

export function plainConversationTitle(title: string): string {
  if (!/(?:^\s{0,3}#{1,6}\s|[*_`\[])/.test(title)) return title
  return fromMarkdown(title).children.map(titleText).join(' ').trim()
}

export function sanitizeConversationTitle(title: string): string {
  return plainConversationTitle(title)
    .replace(/["'\r\n]+/g, ' ')
    .trim()
}

export function truncateFirstUserMessageTitleSource(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ')
  if (normalized.length <= FIRST_USER_MESSAGE_TITLE_MAX_LENGTH) return normalized
  // Clamp the cut so it can't land between an emoji's surrogate halves and
  // persist a lone surrogate as the title.
  return normalized.slice(0, clampSurrogateBoundary(normalized, FIRST_USER_MESSAGE_TITLE_MAX_LENGTH)).trim()
}

export function buildFirstUserMessageTitle(userText: string): string {
  return sanitizeConversationTitle(truncateFirstUserMessageTitleSource(userText))
}

export function normalizeConversationTitle(title: string | null | undefined): string {
  return (title ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}
