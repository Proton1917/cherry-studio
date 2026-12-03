import type { AssistantCreateValues } from '@shared/ai/assistantCreateDto'
import type { UniqueModelId } from '@shared/data/types/model'

export type ResourceCreateWizardKind = 'assistant'

export type AvatarImageDraft = {
  data: Uint8Array<ArrayBuffer>
  previewUrl: string
}

export type ResourceCreateWizardFormValues = Omit<AssistantCreateValues, 'modelId' | 'mcpServerIds'> & {
  avatarImage: AvatarImageDraft | null
  modelId: UniqueModelId | null
  mcpServerIds: string[]
}

export type ResourceCreateWizardValues = AssistantCreateValues
