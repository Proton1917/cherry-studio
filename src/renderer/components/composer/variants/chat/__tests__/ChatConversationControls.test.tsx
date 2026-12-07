import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ChatConversationControls } from '../ChatConversationControls'

vi.unmock('@cherrystudio/ui')

const renderControls = (props: { assistantName?: string; iconOnly?: boolean } = {}) =>
  render(
    <ChatConversationControls
      assistantId="assistant-1"
      assistantName="Translator"
      providers={[]}
      mentionedModels={[]}
      mentionedModelSelectorValue={[]}
      lockedMentionedModels={[]}
      mentionedModelMultiSelectMode={false}
      selectModelLabel="Select model"
      shouldAutoSelectCreatedAssistant={false}
      assistantTriggerAction="edit"
      side="bottom"
      onAssistantChange={vi.fn()}
      onModelSelect={vi.fn()}
      onMentionedModelsSelect={vi.fn()}
      onMentionedModelMultiSelectModeChange={vi.fn()}
      onMentionedModelSelectorRestore={vi.fn()}
      {...props}
    />
  )

describe('ChatConversationControls', () => {
  it('names the Assistant in the top bar without an avatar or emoji', () => {
    renderControls({ assistantName: '📧 Translator' })

    const trigger = screen.getByRole('button', { name: /Translator/ })
    expect(trigger.querySelector('img')).toBeNull()
    expect(screen.queryByRole('button', { name: /的资料|profile/i })).toBeNull()
  })

  it('leaves no empty edit button when the bar collapses to icons', () => {
    renderControls({ iconOnly: true })

    expect(screen.queryByRole('button', { name: /Translator/ })).toBeNull()
  })
})
