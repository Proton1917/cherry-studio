import { REASONING_EFFORT_ORDER } from '@cherrystudio/provider-registry'
import { isManagedCherryAiDefaultModel } from '@shared/data/presets/cherryai'
import type { CherryUIMessage } from '@shared/data/types/message'
import {
  type EndpointType,
  isUniqueModelId,
  type Model,
  parseUniqueModelId,
  UNIQUE_MODEL_ID_SEPARATOR
} from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'
import type { ReasoningEffortOption } from '@shared/types/aiSdk'

import { getLowerBaseModelName, getRawModelId, isNonChatModel } from './model'
import { getOpenAIProEffort, isOpenAIProModelId, type OpenAIProMode, resolveOpenAIProMode } from './openAIProMode'

const DEEPSEEK_PRO_MODE_PATTERN =
  /^(?:deepseek-v4-pro(?:-\d+)?|deepseek-flash|deepseek-v4[.-]1-flash-(?:1017|20261017))$/

export interface CollaborativeProMode {
  kind: 'collaborative'
  adapter: 'deepseek' | 'generic'
  effort?: ReasoningEffortOption
}

type ProMode = OpenAIProMode | CollaborativeProMode

export function getProModeHarnessDefault(model: Model): boolean {
  return DEEPSEEK_PRO_MODE_PATTERN.test(getLowerBaseModelName(getRawModelId(model)))
}

function isProModeHarnessModel(model: Model): boolean {
  if (!model.supportsStreaming || isNonChatModel(model)) return false
  const modelId = getRawModelId(model)
  return !isManagedCherryAiDefaultModel(model.providerId, modelId) && !isOpenAIProModelId(modelId)
}

export function canConfigureProModeHarness(provider: Provider, model: Model, endpointType?: EndpointType): boolean {
  return isProModeHarnessModel(model) && resolveOpenAIProMode(provider, model, endpointType)?.kind !== 'request'
}

export function resolveProMode(provider: Provider, model: Model, endpointType?: EndpointType): ProMode | undefined {
  const openAIProMode = resolveOpenAIProMode(provider, model, endpointType)
  if (openAIProMode?.kind === 'request' || (openAIProMode?.kind === 'model' && openAIProMode.enabled)) {
    return openAIProMode
  }

  const deepseek = getProModeHarnessDefault(model)
  if (!(model.proModeHarness ?? deepseek) || !isProModeHarnessModel(model)) return openAIProMode

  const efforts = model.reasoning?.selectableEfforts
  if (deepseek) {
    return { kind: 'collaborative', adapter: 'deepseek', effort: efforts?.includes('max') === false ? 'high' : 'max' }
  }
  const genericEffort = REASONING_EFFORT_ORDER.findLast(
    (effort) => effort !== 'none' && effort !== 'auto' && efforts?.includes(effort)
  )
  return {
    kind: 'collaborative',
    adapter: 'generic',
    effort: genericEffort ?? (efforts?.includes('auto') ? 'auto' : undefined)
  }
}

export function getProModeEffort(mode: ProMode, model: Model): ReasoningEffortOption | undefined {
  return mode.kind === 'collaborative' ? mode.effort : getOpenAIProEffort(mode, model)
}

export function isProReasoningMessage(message: CherryUIMessage, parent?: CherryUIMessage): boolean {
  if (message.role !== 'assistant') return false
  const metadata = message.metadata
  if (metadata?.proMode !== undefined) return metadata.proMode

  const snapshot = metadata?.messageSnapshot?.model
  const modelId = metadata?.modelId ?? (snapshot && `${snapshot.provider}${UNIQUE_MODEL_ID_SEPARATOR}${snapshot.id}`)
  if (modelId) {
    const parentTurnOptions =
      parent?.role === 'user' && parent.id === metadata?.parentId ? parent.metadata?.turnOptions : undefined
    const savedProModelId = metadata?.turnOptions?.proModeModelId ?? parentTurnOptions?.proModeModelId
    if (savedProModelId === modelId) return true
  }

  const wireModelId = snapshot?.id ?? (isUniqueModelId(modelId) ? parseUniqueModelId(modelId).modelId : modelId)
  return (
    (wireModelId !== undefined && isOpenAIProModelId(wireModelId)) ||
    message.parts.some(
      (part) => part.type === 'reasoning' && part.providerMetadata?.cherry?.reasoningKind === 'summary'
    )
  )
}
