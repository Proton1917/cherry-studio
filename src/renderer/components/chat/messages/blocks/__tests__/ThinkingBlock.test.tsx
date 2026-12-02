import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { invalidateCachedMessageUiStates } from '@renderer/services/messageUiStateCache'

import { MessagePartsScopeProvider } from '../MessagePartsContext'
import ThinkingBlock from '../ThinkingBlock'

// Mock dependencies
const mockUseTranslation = vi.fn()
const mockRenderConfig = vi.hoisted(() => ({
  messageFont: 'sans-serif',
  fontSize: 14,
  thoughtAutoCollapse: true
}))

vi.mock('../../MessageListProvider', () => ({
  useMessageRenderConfig: () => mockRenderConfig
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => mockUseTranslation()
}))

// Mock Markdown component
vi.mock('@renderer/components/chat/messages/markdown/ChatMarkdown', () => ({
  __esModule: true,
  default: ({ block }: any) => (
    <div data-testid="mock-markdown" data-block-id={block.id}>
      Markdown: {block.content}
    </div>
  )
}))

describe('ThinkingBlock', () => {
  beforeEach(() => {
    invalidateCachedMessageUiStates(['thinking-test-message'])
    mockRenderConfig.thoughtAutoCollapse = true
    mockUseTranslation.mockReturnValue({ t: (key: string) => key })
  })

  function renderThought(streaming: boolean) {
    return (
      <MessagePartsScopeProvider messageId="thinking-test-message" parts={[]}>
        <ThinkingBlock id="thought" content="Reasoning text" isStreaming={streaming} />
      </MessagePartsScopeProvider>
    )
  }

  it('allows reading collapsed live reasoning and folds it again when the response completes', () => {
    const view = render(renderThought(true))
    const live = screen.getByRole('button', { name: /message.tools.placeholder.thinking/ })
    expect(live).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(live)
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
    view.rerender(renderThought(false))
    const toggle = screen.getByRole('button', { name: 'common.reasoning_content' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
    expect(screen.getByRole('button', { name: 'common.copy' })).toBeVisible()
  })

  it('keeps the completed reasoning open when automatic collapse is off', () => {
    mockRenderConfig.thoughtAutoCollapse = false
    const view = render(renderThought(true))
    view.rerender(renderThought(false))
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
  })
})
