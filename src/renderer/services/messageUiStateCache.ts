import { isEqual } from 'es-toolkit/compat'
import { LRUCache } from 'lru-cache'

import type { MessageUiState } from '@renderer/types/message'

type MessageUiStateUpdate = MessageUiState | ((current: MessageUiState) => MessageUiState)

const activeMessages = new Map<string, { state?: MessageUiState; listeners: Set<() => void> }>()
const recentMessages = new LRUCache<string, MessageUiState>({ max: 256 })

export function getCachedMessageUiState(messageId: string): MessageUiState {
  return activeMessages.get(messageId)?.state ?? recentMessages.get(messageId) ?? {}
}

export function updateCachedMessageUiState(messageId: string, update: MessageUiStateUpdate): void {
  const current = getCachedMessageUiState(messageId)
  const next = typeof update === 'function' ? update(current) : { ...current, ...update }
  if (isEqual(current, next)) return
  const active = activeMessages.get(messageId)
  if (active) {
    active.state = next
    for (const listener of active.listeners) listener()
  } else recentMessages.set(messageId, next)
}

export function subscribeCachedMessageUiState(messageId: string, listener: () => void): () => void {
  let active = activeMessages.get(messageId)
  if (!active) {
    active = { state: recentMessages.get(messageId), listeners: new Set() }
    recentMessages.delete(messageId)
    activeMessages.set(messageId, active)
  }
  active.listeners.add(listener)
  return () => {
    if (!active.listeners.delete(listener) || active.listeners.size) return
    activeMessages.delete(messageId)
    if (active.state) recentMessages.set(messageId, active.state)
  }
}

export function invalidateCachedMessageUiStates(messageIds: Iterable<string>): void {
  for (const id of messageIds) {
    recentMessages.delete(id)
    const active = activeMessages.get(id)
    if (active?.state) {
      active.state = undefined
      for (const listener of active.listeners) listener()
    }
  }
}
