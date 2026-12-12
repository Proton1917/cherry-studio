import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Tab } from '@shared/data/cache/cacheValueTypes'

import { useConversationNavigationOwner } from '../useConversationNavigationOwner'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (payload: any) => void>(),
  request: vi.fn(() => Promise.resolve())
}))

vi.mock('@logger', () => ({
  loggerService: { withContext: () => ({ warn: vi.fn() }) }
}))
vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: mocks.request },
  useIpcOn: (event: string, handler: (payload: any) => void) => mocks.handlers.set(event, handler)
}))

const target = { conversationType: 'assistant' as const, conversationId: 'topic-1' }

function emit(event: string, payload: unknown): void {
  const handler = mocks.handlers.get(event)
  if (!handler) throw new Error(`Missing ${event} handler`)
  act(() => handler(payload))
}

describe('useConversationNavigationOwner', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.clearAllMocks()
  })

  it('releases the conversation when the window changes sections', () => {
    const chat: Tab = { id: 'home', type: 'route', url: '/app/chat?topicId=topic-1', title: 'Chat' }
    const openTab = () => chat.id
    const { rerender } = renderHook(({ page }) => useConversationNavigationOwner({ activeTab: page, openTab }), {
      initialProps: { page: chat }
    })
    emit('navigation.conversation_ownership_requested', { requestId: 'one', target })
    expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'one',
      ownsTarget: true
    })
    rerender({ page: { ...chat, url: '/app/translate' } })
    emit('navigation.conversation_ownership_requested', { requestId: 'two', target })
    expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'two',
      ownsTarget: false
    })
  })
})
