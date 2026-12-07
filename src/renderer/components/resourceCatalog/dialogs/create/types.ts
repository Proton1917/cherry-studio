import type { AssistantCreateValues } from '@shared/ai/assistantCreateDto'
import type { UniqueModelId } from '@shared/data/types/model'

export type ResourceCreateWizardKind = 'assistant'

export type ResourceCreateWizardFormValues = Omit<AssistantCreateValues, 'modelId' | 'mcpServerIds'> & {
  modelId: UniqueModelId | null
  mcpServerIds: string[]
}

export type ResourceCreateWizardValues = AssistantCreateValues
