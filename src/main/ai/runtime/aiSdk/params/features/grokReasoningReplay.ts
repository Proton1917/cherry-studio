import type { LanguageModelMiddleware } from 'ai'

import { definePlugin } from '@cherrystudio/ai-core'
import { ENDPOINT_TYPE } from '@shared/data/types/model'

import type { RequestFeature } from '../feature'

export function createGrokReasoningReplayMiddleware(): LanguageModelMiddleware {
  return {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => ({
      ...params,
      prompt: params.prompt.map((message) => {
        if (message.role !== 'assistant') return message
        return {
          ...message,
          content: message.content.filter((part) => part.type !== 'reasoning' || !part.providerOptions?.grokCli)
        }
      })
    })
  }
}

export const grokReasoningReplayFeature: RequestFeature = {
  name: 'grok-reasoning-replay',
  applies: (scope) => scope.endpointType === ENDPOINT_TYPE.OPENAI_RESPONSES,
  contributeModelAdapters: () => [
    definePlugin({
      name: 'grok-reasoning-replay',
      enforce: 'pre',
      configureContext: (context) => {
        context.middlewares ??= []
        context.middlewares.push(createGrokReasoningReplayMiddleware())
      }
    })
  ]
}
