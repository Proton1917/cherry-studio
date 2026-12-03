import type { LanguageModelV3CallOptions } from '@ai-sdk/provider'
import { expect, it } from 'vitest'

import { createGrokReasoningReplayMiddleware } from '../grokReasoningReplay'

it('keeps ordinary Responses reasoning and omits retired CLI ciphertext on a topic continuation', async () => {
  const text = { type: 'text', text: 'Previous answer' } as const
  const apiReasoning = {
    type: 'reasoning',
    text: '',
    providerOptions: { openai: { reasoningEncryptedContent: 'api' } }
  } as const
  const cliReasoning = {
    type: 'reasoning',
    text: '',
    providerOptions: { grokCli: { providerId: 'grok-cli', modelId: 'grok-4.7' } }
  } as const
  const params: LanguageModelV3CallOptions = {
    prompt: [{ role: 'assistant', content: [cliReasoning, apiReasoning, text] }]
  }
  const middleware = createGrokReasoningReplayMiddleware()
  const model = (await import('@ai-sdk/openai')).openai.responses('gpt-5')
  const next = await middleware.transformParams!({ type: 'generate', params, model })
  expect(next.prompt).toEqual([{ role: 'assistant', content: [apiReasoning, text] }])
  expect(params.prompt[0].content).toHaveLength(3)
})
