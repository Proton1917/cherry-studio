import {
  MODALITY,
  type Modality,
  type Model,
  MODEL_CAPABILITY,
  type ModelCapability,
  type ModelTag,
  SERVER_TOOL
} from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'
import { isFreeModel } from '@shared/utils/model'
import { resolveProMode } from '@shared/utils/proMode'
import { isBuiltinWebSearchAvailable } from '@shared/utils/provider'

export const MODEL_DISPLAY_CAPABILITY_TAGS = [
  // Input modalities
  MODEL_CAPABILITY.IMAGE_RECOGNITION,
  MODEL_CAPABILITY.AUDIO_RECOGNITION,
  MODEL_CAPABILITY.VIDEO_RECOGNITION,
  // Capabilities
  MODEL_CAPABILITY.REASONING,
  MODEL_CAPABILITY.FUNCTION_CALL,
  MODEL_CAPABILITY.EMBEDDING,
  MODEL_CAPABILITY.RERANK
] as const satisfies readonly ModelCapability[]

const MODEL_STANDARD_DISPLAY_TAGS = [
  ...MODEL_DISPLAY_CAPABILITY_TAGS,
  SERVER_TOOL.WEB_SEARCH,
  'free'
] as const satisfies readonly ModelTag[]

export const MODEL_DISPLAY_TAGS = [...MODEL_STANDARD_DISPLAY_TAGS, 'pro-native', 'pro-harness'] as const

export type ModelDisplayCapabilityTag = (typeof MODEL_DISPLAY_CAPABILITY_TAGS)[number]
export type ModelDisplayTag = (typeof MODEL_DISPLAY_TAGS)[number]

const INPUT_MODALITY_BY_DISPLAY_TAG: Partial<Record<ModelDisplayCapabilityTag, Modality>> = {
  [MODEL_CAPABILITY.IMAGE_RECOGNITION]: MODALITY.IMAGE,
  [MODEL_CAPABILITY.AUDIO_RECOGNITION]: MODALITY.AUDIO,
  [MODEL_CAPABILITY.VIDEO_RECOGNITION]: MODALITY.VIDEO
}

export interface ModelTagVisibilityOptions {
  showFree?: boolean
  showReasoning?: boolean
  showToolsCalling?: boolean
}

export function isModelTagVisible(
  tag: ModelDisplayTag,
  { showFree = true, showReasoning = true, showToolsCalling = true }: ModelTagVisibilityOptions = {}
) {
  if (tag === 'free') {
    return showFree
  }

  if (tag === MODEL_CAPABILITY.REASONING) {
    return showReasoning
  }

  if (tag === MODEL_CAPABILITY.FUNCTION_CALL) {
    return showToolsCalling
  }

  return true
}

export function getProModeDisplayTag(model: Model, provider?: Provider) {
  const mode = provider ? resolveProMode(provider, model) : undefined
  if (!mode || (mode.kind === 'model' && !mode.enabled)) return undefined
  return mode.kind === 'collaborative' ? 'pro-harness' : 'pro-native'
}

export function modelMatchesDisplayTag(model: Model, tag: ModelDisplayTag, provider?: Provider) {
  if (tag === 'pro-native' || tag === 'pro-harness') return getProModeDisplayTag(model, provider) === tag

  if (tag === 'free') {
    return isFreeModel(model)
  }

  if (tag === SERVER_TOOL.WEB_SEARCH) {
    return provider ? isBuiltinWebSearchAvailable(model, provider) : false
  }

  return modelMatchesDisplayCapabilityTag(model, tag)
}

function modelMatchesDisplayCapabilityTag(
  model: Pick<Model, 'capabilities' | 'inputModalities'>,
  tag: ModelDisplayCapabilityTag
) {
  const inputModality = INPUT_MODALITY_BY_DISPLAY_TAG[tag]
  return model.capabilities.includes(tag) || Boolean(inputModality && model.inputModalities?.includes(inputModality))
}

export function getModelDisplayCapabilityTags(model: Pick<Model, 'capabilities' | 'inputModalities'>) {
  return MODEL_DISPLAY_CAPABILITY_TAGS.filter((tag) => modelMatchesDisplayCapabilityTag(model, tag))
}

export function getModelDisplayTags(model: Model, options?: ModelTagVisibilityOptions, provider?: Provider) {
  const tags: ModelDisplayTag[] = MODEL_STANDARD_DISPLAY_TAGS.filter(
    (tag) => isModelTagVisible(tag, options) && modelMatchesDisplayTag(model, tag, provider)
  )
  const proModeTag = getProModeDisplayTag(model, provider)
  if (proModeTag) tags.push(proModeTag)
  return tags
}
