import { describe, expect, it } from 'vitest'

import type { CherryUIMessage } from '@shared/data/types/message'

import { isProReasoningMessage } from '../proMode'

describe('isProReasoningMessage', () => {
  const modelId = 'deepseek::deepseek-v4-pro'
  const parent: CherryUIMessage = {
    id: 'question',
    role: 'user',
    parts: [],
    metadata: { turnOptions: { proModeModelId: modelId } }
  }
  const answer: CherryUIMessage = {
    id: 'answer',
    role: 'assistant',
    parts: [],
    metadata: { modelId, parentId: parent.id }
  }

  it('uses the actual execution mode when a related message requested Pro', () => {
    expect(isProReasoningMessage({ ...answer, metadata: { ...answer.metadata, proMode: false } }, parent)).toBe(false)
    expect(isProReasoningMessage({ ...answer, metadata: { proMode: true } })).toBe(true)
  })

  it('recovers historical Pro from the correct parent and selected model', () => {
    expect(isProReasoningMessage(answer, parent)).toBe(true)
    expect(isProReasoningMessage(answer, { ...parent, id: 'different-question' })).toBe(false)
    expect(
      isProReasoningMessage(
        { ...answer, metadata: { ...answer.metadata, modelId: 'together::deepseek-ai/DeepSeek-V4.1-Flash-1017' } },
        parent
      )
    ).toBe(false)
  })

  it('distinguishes a standalone GPT Pro model from normal DeepSeek V4 Pro max effort', () => {
    expect(isProReasoningMessage({ ...answer, metadata: { modelId: 'openrouter::openai/gpt-6.2-sol-pro' } })).toBe(true)
    expect(isProReasoningMessage({ ...answer, metadata: { modelId, turnOptions: { reasoningEffort: 'max' } } })).toBe(
      false
    )
  })

  it('uses the archived collaborative summary marker when the execution flag is absent', () => {
    const legacy: CherryUIMessage = {
      ...answer,
      parts: [
        {
          type: 'reasoning',
          state: 'done',
          text: 'Public reasoning summary',
          providerMetadata: { cherry: { reasoningKind: 'summary' } }
        }
      ]
    }
    expect(isProReasoningMessage(legacy)).toBe(true)
    expect(isProReasoningMessage({ ...legacy, metadata: { ...legacy.metadata, proMode: false } })).toBe(false)
    expect(
      isProReasoningMessage({
        ...answer,
        parts: [
          {
            type: 'reasoning',
            state: 'done',
            text: 'Provider summary',
            providerMetadata: { openai: { itemId: 'rs_1' } }
          }
        ]
      })
    ).toBe(false)
  })
})
