import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Ui from '@cherrystudio/ui'

import type { MessageListMeta } from '../../types'
import MessageHeader from '../MessageHeader'

const providerState = vi.hoisted(() => ({
  actions: {} as {
    navigateToRoute?: (target: { path: string; query?: Record<string, string> }) => void
    selectMessage?: (messageId: string, selected: boolean) => void
    toggleAuthorProfile?: () => void
  },
  selection: undefined as { isMultiSelectMode: boolean; selectedMessageIds: string[] } | undefined,
  meta: {} as Partial<MessageListMeta>
}))

vi.mock('@cherrystudio/ui', async (original) => {
  const actual = await original<typeof Ui>()
  return {
    Avatar: actual.Avatar,
    AvatarFallback: actual.AvatarFallback,
    AvatarImage: actual.AvatarImage,
    EmojiIcon: actual.EmojiIcon,
    CustomTag: actual.CustomTag,
    Badge: ({ asChild, children }: { asChild?: boolean; children?: ReactNode }) =>
      asChild ? <>{children}</> : <span>{children}</span>,
    Checkbox: ({
      className,
      ...props
    }: {
      className?: string
      checked?: boolean
      onCheckedChange?: (checked: boolean) => void
      [key: string]: unknown
    }) => {
      const domProps = { ...props }
      delete domProps.checked
      delete domProps.onCheckedChange

      return <div className={className} role="checkbox" {...domProps} />
    },
    EmojiAvatar: ({ children, className }: { children?: ReactNode; className?: string }) => (
      <div className={className}>{children}</div>
    ),
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>
  }
})

vi.mock('@renderer/utils/naming', () => ({
  removeLeadingEmoji: (value: string) => value
}))

vi.mock('../../MessageListProvider', () => ({
  useMessageListActions: () => providerState.actions,
  useOptionalMessageListActions: () => providerState.actions,
  useMessageListMeta: () => ({
    assistantProfile: undefined,
    ...providerState.meta
  }),
  useMessageListSelection: () => providerState.selection,
  useMessageRenderConfig: () => ({
    userName: 'User',
    messageStyle: 'plain'
  })
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { agent?: string; session?: string; round?: number }) => {
      if (key === 'agent.session_delivery.from') return `From ${values?.agent} / ${values?.session}`
      if (key === 'agent.session_turn_origin.goal_round') return `Goal round ${values?.round}`
      return key
    }
  })
}))

const createMessage = (role: 'assistant' | 'user' | 'system' = 'assistant', extra: Record<string, unknown> = {}) =>
  ({
    id: 'message-1',
    role,
    createdAt: new Date('2026-06-06T00:00:00.000Z').toISOString(),
    updatedAt: new Date('2026-06-06T00:00:00.000Z').toISOString(),
    ...extra
  }) as Parameters<typeof MessageHeader>[0]['message']

describe('MessageHeader', () => {
  beforeEach(() => {
    providerState.actions = {}
    providerState.selection = undefined
    providerState.meta = {}
  })

  it('shows the actual reply’s Pro badge right after its model name and renders a standalone suffix as that badge', () => {
    const flash = { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', provider: 'deepseek' }
    const reply = (model: typeof flash, proMode: boolean) => (
      <MessageHeader message={createMessage('assistant', { model, proMode })} showModelIdentity />
    )
    const view = render(reply(flash, true))
    const badge = screen.getByText('Pro').closest('[data-message-pro-badge]')
    expect(badge).toBeVisible()
    expect(badge?.previousElementSibling).toHaveTextContent(flash.name)

    view.rerender(reply(flash, false))
    expect(screen.queryByText('Pro')).toBeNull()

    const standalone = { id: 'gpt-6.2-sol-pro', name: 'GPT-6.2 Sol Pro', provider: 'openai' }
    view.rerender(reply(standalone, true))
    const standaloneLabel = screen.getByTitle(standalone.name)
    expect(standaloneLabel).toHaveTextContent('GPT-6.2 Sol')
    expect(standaloneLabel.nextElementSibling).toHaveTextContent('Pro')
  })

  it('attributes historical system records to the system instead of the user', () => {
    render(<MessageHeader message={createMessage('system')} />)
    expect(screen.getByText('chat.message.system')).toBeInTheDocument()
    expect(screen.queryByText('User')).not.toBeInTheDocument()
  })

  it('keeps the body DOM and focus when the Run identity slot becomes visible', () => {
    const message = createMessage('assistant', { messageSnapshot: { id: 'agent', name: 'Run author' } })
    const body = <button type="button">Tool approval</button>
    const view = render(<MessageHeader message={message} showHeader={false} contentSlot={body} />)
    const tool = screen.getByRole('button', { name: 'Tool approval' })
    tool.focus()
    expect(screen.queryByText('Run author')).not.toBeInTheDocument()
    view.rerender(<MessageHeader message={message} showHeader contentSlot={body} />)
    expect(screen.getByText('Run author')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Tool approval' })).toBe(tool)
    expect(tool).toHaveFocus()
  })

  it('shows the author by name only, never an emoji or image avatar', () => {
    providerState.meta = { assistantProfile: { name: 'Live', avatar: '😀' } }
    render(
      <MessageHeader
        message={createMessage('assistant', {
          messageSnapshot: { id: 'a1', name: 'Frozen', emoji: '🎓', avatarFileId: 'file:frozen' }
        })}
      />
    )
    expect(screen.getByText('Frozen')).toBeVisible()
    expect(screen.queryByText('🎓')).toBeNull()
    expect(screen.queryByText('😀')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('turns the assistant name into the profile toggle only when the conversation offers a profile', () => {
    providerState.meta = { assistantProfile: { name: 'Writer' } }
    const { rerender } = render(<MessageHeader message={createMessage()} />)
    expect(screen.queryByRole('button', { name: 'chat.profile_pane.open' })).toBeNull()

    let opened = 0
    providerState.actions = { toggleAuthorProfile: () => opened++ }
    rerender(<MessageHeader message={createMessage('assistant', { id: 'message-2' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'chat.profile_pane.open' }))
    expect(opened).toBe(1)

    // A user message never opens the Assistant's profile from its own name.
    rerender(<MessageHeader message={createMessage('user', { id: 'message-3' })} />)
    expect(screen.queryByRole('button', { name: 'chat.profile_pane.open' })).toBeNull()
  })

  it('explains a runtime-started assistant turn with its origin', () => {
    // A goal round has no user message above it; the badge is the transcript's only explanation.
    const { getByText } = render(
      <MessageHeader message={createMessage('assistant', { turnOrigin: { kind: 'goal-round', round: 2 } })} />
    )
    expect(getByText('Goal round 2')).toBeTruthy()
  })

  it('renders no badge for a background continuation', () => {
    const { queryByText } = render(
      <MessageHeader message={createMessage('assistant', { turnOrigin: { kind: 'background-work' } })} />
    )
    expect(queryByText(/Goal round/)).toBeNull()
    expect(queryByText('agent.session_turn_origin.background_work')).toBeNull()
  })

  it('shows durable sender attribution without transport status on a received message', () => {
    const sender = { agentId: 'agent-a', sessionId: 'session-a' }
    const { getByText } = render(
      <MessageHeader
        message={createMessage('user', {
          delivery: {
            version: 1,
            sender,
            receiver: { agentId: 'agent-b', sessionId: 'session-b' },
            senderSnapshot: { agentName: 'Agent A', sessionName: 'Research' },
            receiverSnapshot: { agentName: 'Agent B', sessionName: 'Build' },
            replyPolicy: 'none',
            turnRef: null,
            sourceMessageId: null,
            outcome: null,
            error: null,
            statusAt: '2026-06-06T00:00:01.000Z',
            status: 'accepted',
            inReplyTo: null
          }
        })}
      />
    )

    expect(getByText('From Agent A / Research')).toBeTruthy()
  })

  it('opens the sending session from durable attribution', async () => {
    const user = userEvent.setup()
    const navigateToRoute = vi.fn()
    providerState.actions = { navigateToRoute }

    render(
      <MessageHeader
        message={createMessage('user', {
          delivery: {
            version: 1,
            sender: { agentId: 'agent-a', sessionId: 'session-source' },
            receiver: { agentId: 'agent-b', sessionId: 'session-current' },
            senderSnapshot: { agentName: 'Agent A', sessionName: 'Research' },
            receiverSnapshot: { agentName: 'Agent B', sessionName: 'Build' },
            replyPolicy: 'none',
            turnRef: null,
            sourceMessageId: null,
            outcome: null,
            error: null,
            statusAt: '2026-06-06T00:00:01.000Z',
            status: 'accepted',
            inReplyTo: null
          }
        })}
      />
    )

    await user.click(screen.getByRole('button', { name: /From Agent A \/ Research/ }))

    expect(navigateToRoute).toHaveBeenCalledWith({
      path: '/app/agents',
      query: { sessionId: 'session-source' }
    })
  })
})
