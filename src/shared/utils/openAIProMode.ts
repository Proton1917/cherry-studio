import { ENDPOINT_TYPE, type EndpointType, type Model } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'

import { getLowerBaseModelName, getRawModelId } from './model'
import { matchesPreset } from './provider'

const OPENAI_NATIVE_PRO_MODELS = new Set([
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6.2-astra',
  'gpt-6.2-sol'
])

const OPENAI_INDEPENDENT_PRO_FAMILIES = new Set(['o3', 'gpt-5', 'gpt-5.2', 'gpt-5.4', 'gpt-5.5'])

const OPENAI_PRO_EFFORT = 'high'

export type OpenAIProMode =
  | { kind: 'request'; transport: 'responses' | 'openrouter-chat' | 'persistent' }
  | { kind: 'model'; enabled: boolean; alternateModelId: string }

export function getOpenAIProEffort(mode: OpenAIProMode, model: Model): typeof OPENAI_PRO_EFFORT | undefined {
  if (mode.kind === 'request' && mode.transport === 'persistent') return undefined
  if (mode.kind === 'request' || (mode.enabled && model.reasoning?.selectableEfforts?.includes(OPENAI_PRO_EFFORT))) {
    return OPENAI_PRO_EFFORT
  }
  return undefined
}

export function isOpenAIProModelId(modelId: string): boolean {
  const slug = getLowerBaseModelName(modelId).replace(/-\d{4}-\d{2}-\d{2}$/, '')
  if (!slug.endsWith('-pro')) return false
  const family = slug.slice(0, -4)
  return OPENAI_INDEPENDENT_PRO_FAMILIES.has(family) || OPENAI_NATIVE_PRO_MODELS.has(family)
}

export function resolveOpenAIProMode(
  provider: Provider,
  model: Model,
  endpointType: EndpointType | undefined = model.endpointTypes?.[0] ?? provider.defaultChatEndpoint
): OpenAIProMode | undefined {
  const openRouter = matchesPreset(provider, 'openrouter')
  if (!openRouter && !matchesPreset(provider, 'openai')) return undefined
  const adapterFamily = endpointType ? provider.endpointConfigs?.[endpointType]?.adapterFamily : undefined
  const responses = endpointType === ENDPOINT_TYPE.OPENAI_RESPONSES && adapterFamily === 'openai'
  const chatCompletions = endpointType === ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
  const openRouterChat = openRouter && chatCompletions && adapterFamily === 'openrouter'

  const prefix = openRouter ? 'openai/' : ''
  const apiModelId = getRawModelId(model)
  if (!apiModelId.startsWith(prefix)) return undefined
  const modelId = apiModelId.slice(prefix.length)
  if (modelId === 'gpt-6.3-astra' && (responses || openRouterChat)) {
    return { kind: 'request', transport: 'persistent' }
  }
  if (
    (responses || openRouterChat) &&
    (OPENAI_NATIVE_PRO_MODELS.has(modelId) || (!openRouter && modelId === 'gpt-5.6'))
  ) {
    return { kind: 'request', transport: responses ? 'responses' : 'openrouter-chat' }
  }

  const enabled = modelId.endsWith('-pro')
  const baseModelId = enabled ? modelId.slice(0, -4) : modelId
  const nativeStandardChat =
    !openRouter && !enabled && chatCompletions && (adapterFamily === 'openai' || adapterFamily === 'openai-compatible')
  if (
    (responses || openRouterChat || nativeStandardChat) &&
    (OPENAI_INDEPENDENT_PRO_FAMILIES.has(baseModelId) ||
      (openRouter && enabled && OPENAI_NATIVE_PRO_MODELS.has(baseModelId)))
  ) {
    return { kind: 'model', enabled, alternateModelId: `${prefix}${baseModelId}${enabled ? '' : '-pro'}` }
  }
  return undefined
}

export function usesPersistentReasoning(provider: Provider, model: Model, selectedModelId?: string): boolean {
  if (selectedModelId !== model.id) return false
  const mode = resolveOpenAIProMode(provider, model)
  return mode?.kind === 'request' && mode.transport === 'persistent'
}
