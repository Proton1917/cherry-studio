import { projectionIpc } from '@test-mocks/renderer/ProjectionIpc'
import { act, render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'

import { ProjectionReaderProvider } from '@renderer/hooks/agent/ProjectionReaderProvider'
import { MessageProjectionService } from '@renderer/services/aiTransport/MessageProjectionService'
import type { LivePartPatch, TimelinePlacement } from '@shared/ai/messageProjection'
import type { CherryMessagePart } from '@shared/data/types/message'

import { KeyedMessageActivityStore } from '../../hooks/useMessageActivityState'
import { MessageListProvider } from '../../MessageListProvider'
import {
  DEFAULT_MESSAGE_LIST_CONFIG,
  defaultMessageRenderConfig,
  type MessageListItem,
  type MessageListProviderValue
} from '../../types'
import { MessagePartsScopeProvider } from '../MessagePartsContext'
import MessagePartsRenderer from '../MessagePartsRenderer'

it('keeps the latest published reasoning visible through tools and synthesis, then folds it away', async () => {
  const ipc = projectionIpc()
  const store = new MessageProjectionService()
  const target = { kind: 'topic', topicId: 'preview-topic' } as const
  const stop = store.subscribe(target, () => {})
  const attachment = ipc.attachments[0]
  const message: MessageListItem = {
    id: 'preview-reply',
    role: 'assistant',
    assistantId: 'assistant',
    topicId: target.topicId,
    createdAt: '2026-01-01T00:00:00Z',
    status: 'pending',
    proMode: true,
    thinkingTokens: { count: 992, estimated: true }
  }
  const activity = new KeyedMessageActivityStore()
  activity.update([message.id], [], 'streaming')
  const parts: CherryMessagePart[] = [{ type: 'reasoning', state: 'streaming', text: '' }]
  await act(async () =>
    attachment.resolve({
      ...target,
      revision: 0,
      executions: [],
      messages: [{ id: message.id, role: 'assistant', parts, partIds: ['reasoning'] }]
    })
  )
  const reader = store.partsFor(target)
  const tree = (item: MessageListItem, messageParts: CherryMessagePart[]) => {
    const value: MessageListProviderValue = {
      state: {
        ...DEFAULT_MESSAGE_LIST_CONFIG,
        topic: { id: target.topicId, name: 'Preview topic' } as MessageListProviderValue['state']['topic'],
        messages: [item],
        partsByMessageId: { [item.id]: messageParts },
        messageNavigation: 'none',
        renderConfig: { ...defaultMessageRenderConfig, processDisplay: 'thinking', thoughtAutoCollapse: true },
        messageActivityStore: activity,
        getMessageActivityState: activity.getSnapshot
      },
      actions: {},
      meta: { selectionLayer: false }
    }
    return (
      <ProjectionReaderProvider reader={reader}>
        <MessageListProvider value={value}>
          <MessagePartsScopeProvider messageId={item.id} parts={messageParts}>
            <MessagePartsRenderer message={item} />
          </MessagePartsScopeProvider>
        </MessageListProvider>
      </ProjectionReaderProvider>
    )
  }
  const view = render(tree(message, parts))
  const header = () => within(screen.getByRole('button', { name: /^Reason(?:ing|ed)/ }))
  let revision = 0
  const publish = (patches: LivePartPatch<TimelinePlacement>[]) =>
    act(() => ipc.emit(attachment.subscriptionId, { kind: 'topic', type: 'parts', revision: ++revision, patches }))
  try {
    expect(screen.getByRole('button', { name: /^Reasoning/ })).toHaveAttribute('aria-expanded', 'false')
    expect(header().queryByText('Inspecting the constraints')).toBeNull()
    publish([{ type: 'part-append', partId: 'reasoning', text: 'Inspecting the constraints' }])
    expect(header().getByText('Inspecting the constraints')).toBeVisible()

    publish([
      { type: 'part-finish', partId: 'reasoning' },
      { type: 'part-open', kind: 'reasoning', messageId: message.id, partId: 'summary', pos: 10 }
    ])
    expect(header().getByText('Inspecting the constraints')).toBeVisible()
    publish([{ type: 'part-append', partId: 'summary', text: 'Quick summary\nThe bound is sharp' }])
    expect(header().getByText('The bound is sharp')).toBeVisible()

    const tool: CherryMessagePart = {
      type: 'dynamic-tool',
      toolName: 'lookup',
      toolCallId: 'tool-call',
      state: 'input-available',
      input: {}
    }
    publish([{ type: 'part-add', partId: 'tool', part: tool, placement: { messageId: message.id, pos: 20 } }])
    expect(header().getByText('The bound is sharp')).toBeVisible()
    publish([{ type: 'part-append', partId: 'summary', text: '\nVerified the edge case' }])
    expect(header().getByText('Verified the edge case')).toBeVisible()

    publish([
      { type: 'part-finish', partId: 'summary' },
      { type: 'part-open', kind: 'text', messageId: message.id, partId: 'answer', pos: 30 },
      { type: 'part-append', partId: 'answer', text: 'Writing the final answer' }
    ])
    expect(screen.getByRole('button', { name: /^Reasoned/ })).toBeVisible()
    expect(header().getByText('Verified the edge case')).toBeVisible()
    view.rerender(tree({ ...message, thinkingTokens: { count: 1251, estimated: true } }, parts))
    expect(header().getByTitle('≈1,251 tokens')).toHaveTextContent('≈1.3k tokens')

    act(() => activity.update([], [], 'done'))
    const completedParts: CherryMessagePart[] = [
      { type: 'reasoning', text: 'Quick summary\nThe bound is sharp\nVerified the edge case', state: 'done' },
      { type: 'text', text: 'Writing the final answer', state: 'done' }
    ]
    const completed: MessageListItem = {
      ...message,
      status: 'success',
      thinkingTokens: undefined,
      stats: { outputTokens: 9000 }
    }
    view.rerender(tree(completed, completedParts))
    expect(header().queryByText('Verified the edge case')).toBeNull()
    expect(header().queryByText(/tokens/)).toBeNull()

    const stats = { outputTokens: 9000, outputTokenDetails: { reasoningTokens: 1251 } }
    view.rerender(tree({ ...completed, stats }, completedParts))
    expect(header().getByTitle('1,251 tokens')).toHaveTextContent('1.3k tokens')
    view.rerender(tree({ ...completed, stats, thinkingTokens: { count: 234, estimated: true } }, completedParts))
    expect(header().getByTitle('≈234 tokens')).toBeVisible()

    const plainParts: CherryMessagePart[] = [
      { type: 'reasoning', text: 'Inspect the original assumptions.', state: 'done' }
    ]
    view.rerender(tree({ ...completed, proMode: false }, plainParts))
    expect(within(screen.getByRole('button', { name: /^Thought/ })).getByTitle(/^≈\d+ tokens$/)).toBeVisible()
  } finally {
    view.unmount()
    stop()
  }
})
