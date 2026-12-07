import { useEffect, useState } from 'react'
import { type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import type { ModelSelectorFilter } from '@renderer/components/ModelSelector'
import {
  CompactModelField,
  type ModelLabels,
  TextInputField
} from '@renderer/components/resourceCatalog/dialogs/components/EditDialogShared'

import type { ResourceCreateWizardFormValues } from '../types'

const EMPTY_MODEL_LABELS: ModelLabels = {
  modelId: null,
  planModelId: null,
  smallModelId: null,
  contextCompressModelId: null
}

type ModelFieldProps = {
  form: UseFormReturn<ResourceCreateWizardFormValues>
  portalContainer: HTMLElement | null
  modelFilter?: ModelSelectorFilter
  isModelDisabled?: ModelSelectorFilter
  onSettingsNavigate?: (navigate: () => void) => void
}

/** Model picker shared by the basic step and the auto-create entry; owns its label state. */
export function CreateModelField({
  form,
  portalContainer,
  modelFilter,
  isModelDisabled,
  onSettingsNavigate,
  includeAgentOnlyModels = false,
  labelClassName = 'font-medium'
}: ModelFieldProps & { includeAgentOnlyModels?: boolean; labelClassName?: string }) {
  const { t } = useTranslation()
  const [modelLabels, setModelLabels] = useState<ModelLabels>(EMPTY_MODEL_LABELS)

  return (
    <CompactModelField
      form={form}
      name="modelId"
      includeAgentOnlyModels={includeAgentOnlyModels}
      label={t('common.model')}
      labelClassName={labelClassName}
      filter={modelFilter}
      isModelDisabled={isModelDisabled}
      portalContainer={portalContainer}
      modelLabels={modelLabels}
      setModelLabels={setModelLabels}
      onSettingsNavigate={onSettingsNavigate}
      triggerClassName="h-9 rounded-md border border-input bg-transparent px-3 hover:bg-accent/50 aria-expanded:bg-accent/50"
    />
  )
}

type BasicInfoStepProps = {
  form: UseFormReturn<ResourceCreateWizardFormValues>
  portalContainer: HTMLElement | null
  modelFilter?: ModelSelectorFilter
  isModelDisabled?: ModelSelectorFilter
  onSettingsNavigate?: (navigate: () => void) => void
}

/**
 * Step 1: name and model. The entry's purpose is the description.
 * Reuses the edit-dialog field components verbatim — field names match. Owns its
 * model-label state so selecting a model re-renders only this step, never the
 * dialog shell (keeps DialogContent's ref stable).
 */
export function BasicInfoStep({
  form,
  portalContainer,
  modelFilter,
  isModelDisabled,
  onSettingsNavigate
}: BasicInfoStepProps) {
  const { t } = useTranslation()

  useEffect(() => {
    form.setFocus('name')
  }, [form])

  return (
    <div className="flex flex-col gap-4">
      <TextInputField
        form={form}
        name="name"
        required
        label={t('common.name')}
        placeholder={t('library.config.dialogs.create.name_placeholder')}
      />

      <CreateModelField
        form={form}
        portalContainer={portalContainer}
        modelFilter={modelFilter}
        isModelDisabled={isModelDisabled}
        onSettingsNavigate={onSettingsNavigate}
      />
    </div>
  )
}
