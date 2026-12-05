import { fireEvent, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import zh from '@renderer/i18n/locales/zh-cn.json'
import { invalidateCachedMessageUiStates } from '@renderer/services/messageUiStateCache'

import { MessagePartsScopeProvider, ReasoningHeaderContext } from '../MessagePartsContext'
import ThinkingBlock from '../ThinkingBlock'

// Mock dependencies
const mockRenderConfig = vi.hoisted(() => ({
  messageFont: 'sans-serif',
  fontSize: 14,
  thoughtAutoCollapse: true
}))

vi.mock('../../MessageListProvider', () => ({
  useMessageRenderConfig: () => mockRenderConfig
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

const i18n = createInstance()
beforeAll(async () => {
  await i18n.init({
    lng: 'zh-CN',
    load: 'currentOnly',
    keySeparator: false,
    resources: { 'zh-CN': { translation: zh } }
  })
})

describe('ThinkingBlock', () => {
  beforeEach(() => {
    invalidateCachedMessageUiStates(['thinking-test-message'])
    mockRenderConfig.thoughtAutoCollapse = true
  })

  function renderThought(
    streaming: boolean,
    content = 'Reasoning text',
    usage: React.ContextType<typeof ReasoningHeaderContext> = {},
    durationMs?: number,
    animateThinkingTokens?: boolean
  ) {
    return (
      <I18nextProvider i18n={i18n}>
        <MessagePartsScopeProvider messageId="thinking-test-message" parts={[]}>
          <ReasoningHeaderContext value={usage}>
            <ThinkingBlock
              id="thought"
              content={content}
              isStreaming={streaming}
              livePart={streaming ? { type: 'reasoning', text: content, state: 'streaming' } : undefined}
              durationMs={durationMs}
              animateThinkingTokens={animateThinkingTokens}
            />
          </ReasoningHeaderContext>
        </MessagePartsScopeProvider>
      </I18nextProvider>
    )
  }

  it('allows reading collapsed live reasoning and folds it again when the response completes', () => {
    const view = render(renderThought(true))
    const live = screen.getByRole('button', { name: /^Thinking/ })
    expect(live).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(live)
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
    view.rerender(renderThought(false))
    const toggle = screen.getByRole('button', { name: 'Thought' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
    expect(screen.getByRole('button', { name: zh['common.copy'] })).toBeVisible()
  })

  it('keeps the completed reasoning open when automatic collapse is off', () => {
    mockRenderConfig.thoughtAutoCollapse = false
    const view = render(renderThought(true))
    view.rerender(renderThought(false))
    expect(screen.getByText('Markdown: Reasoning text')).toBeVisible()
  })

  it('counts public and hidden Pro reasoning from the reported snapshot, then displays an exact correction', async () => {
    const view = render(renderThought(true, '', { proMode: true }))
    expect(screen.getByRole('button', { name: /^Reasoning \([\d.]+ 秒\)$/ })).toBeVisible()
    view.rerender(renderThought(true, '', { proMode: true, thinkingTokens: { count: 120, estimated: true } }))
    expect(screen.getByRole('button', { name: /^Reasoning \([\d.]+ 秒 · ≈120 tokens\)$/ })).toBeVisible()
    const counter = screen.getByRole('button', { name: /^Reasoning/ })
    const displayed = new Set<string>()
    const observer = new MutationObserver(() => {
      const text = counter.textContent
      if (text) displayed.add(text)
    })
    observer.observe(counter, {
      characterData: true,
      childList: true,
      subtree: true
    })
    try {
      view.rerender(renderThought(true, '', { proMode: true, thinkingTokens: { count: 1500, estimated: true } }))
      expect(await screen.findByRole('button', { name: /≈1\.5k tokens/ })).toBeVisible()
      expect([...displayed].some((text) => /≈[2-9]\d{2} tokens/.test(text))).toBe(true)
      expect([...displayed].some((text) => /≈1\.[1-4]k tokens/.test(text))).toBe(true)
    } finally {
      observer.disconnect()
    }

    view.rerender(
      renderThought(
        true,
        'Reasoning text',
        { proMode: true, thinkingTokens: { count: 1251, estimated: true } },
        undefined,
        false
      )
    )
    expect(screen.getByTitle('≈1,251 tokens')).toHaveTextContent('≈1.3k tokens')
    view.rerender(
      renderThought(
        false,
        'Reasoning text',
        { proMode: true, thinkingTokens: { count: 1000, estimated: false } },
        90_600
      )
    )
    expect(screen.getByRole('button', { name: 'Reasoned (90.6 秒 · 1k tokens)' })).toBeVisible()
    view.rerender(renderThought(false, 'Reasoning text', { thinkingTokens: { count: 0, estimated: false } }))
    expect(screen.getByRole('button', { name: 'Thought (0 tokens)' })).toBeVisible()
    view.rerender(renderThought(false, '', { proMode: true, thinkingTokens: { count: 1000, estimated: false } }))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([
    ['paused', 'Paused'],
    ['error', 'Failed']
  ] as const)('keeps the interrupted phase visible when the reply is %s', (status, label) => {
    render(renderThought(false, 'Reasoning text', { proMode: true, status }, 90_600))

    expect(screen.getByRole('button', { name: `${label} (90.6 秒)` })).toBeVisible()
  })

  it('labels tool-only activity without a reasoning phase', () => {
    const block = (streaming: boolean) => (
      <I18nextProvider i18n={i18n}>
        <MessagePartsScopeProvider messageId="thinking-test-message" parts={[]}>
          <ThinkingBlock id="tools" content="" isStreaming={streaming} toolCount={1}>
            <span>Tool details</span>
          </ThinkingBlock>
        </MessagePartsScopeProvider>
      </I18nextProvider>
    )
    const view = render(block(true))
    expect(screen.getByRole('button', { name: /^Using tools/ })).toBeVisible()
    view.rerender(block(false))
    expect(screen.getByRole('button', { name: /^Tools/ })).toBeVisible()
  })
})
