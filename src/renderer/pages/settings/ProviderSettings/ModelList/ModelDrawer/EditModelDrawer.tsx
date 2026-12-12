import { Check, ChevronDown, ChevronUp, CircleHelp } from 'lucide-react'
import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Switch,
  Tooltip
} from '@cherrystudio/ui'
import CopyIcon from '@renderer/components/icons/CopyIcon'
import { useModelMutations } from '@renderer/hooks/useModel'
import { useProvider } from '@renderer/hooks/useProvider'
import { toast } from '@renderer/services/toast'
import { getProModeDisplayTag } from '@renderer/utils/model'
import { getDefaultGroupName } from '@renderer/utils/naming'
import { nearestThinkingOption } from '@shared/ai/reasoning'
import type { UpdateModelDto } from '@shared/data/api/schemas/models'
import { type EndpointType, type Model } from '@shared/data/types/model'
import { parseUniqueModelId } from '@shared/data/types/model'
import { canConfigureProModeHarness, getProModeHarnessDefault } from '@shared/utils/proMode'

import { useCopyToClipboard } from '../../hooks/useCopyToClipboard'
import ProviderActions from '../../primitives/ProviderActions'
import ProviderField from '../../primitives/ProviderField'
import ProviderSection from '../../primitives/ProviderSection'
import ProviderSettingsDrawer from '../../primitives/ProviderSettingsDrawer'
import { drawerClasses, fieldClasses, ProviderHelpText } from '../../primitives/ProviderSettingsPrimitives'
import {
  areModelClassificationsEqual,
  buildModelCapabilities,
  buildModelInputModalities,
  getInitialModelClassification,
  getModelApiId
} from './helpers'
import { ModelBasicFields } from './ModelBasicFields'
import { ModelClassificationControls } from './ModelClassificationControls'
import { ModelContextWindowFields } from './ModelContextWindowFields'
import { ModelPricingFields } from './ModelPricingFields'
import {
  applyModelPurpose,
  getInitialChatEndpointType,
  getModelDrawerMode,
  getProviderChatEndpointTypes,
  inferModelPurpose,
  type ModelPurposeFields
} from './modelPurpose'
import { ModelPurposeFields as ModelPurposeFieldsControl } from './ModelPurposeFields'
import { OpenRouterModelRouting } from './OpenRouterModelRouting'
import type {
  ModelCapabilityToggle,
  ModelClassificationState,
  ModelDrawerMode,
  ModelInputModality,
  ModelPrimaryType
} from './types'

interface EditModelDrawerProps {
  providerId: string
  open: boolean
  model: Model | null
  onClose: () => void
}

interface BuildPatchOverrides {
  reasoning?: UpdateModelDto['reasoning']
  endpointTypes?: EndpointType[]
  purposeFields?: ModelPurposeFields
  classification?: ModelClassificationState
  supportsStreaming?: boolean
  proModeHarness?: boolean
  pricing?: Model['pricing']
  contextWindow?: number | null
  maxInputTokens?: number | null
  maxOutputTokens?: number | null
}

interface AutoSaveQueueItem {
  providerId: string
  modelId: string
  patch: UpdateModelDto
}

export default function EditModelDrawer({ providerId, open, model: modelProp, onClose }: EditModelDrawerProps) {
  const { t } = useTranslation()
  const { provider } = useProvider(providerId)
  const { updateModel } = useModelMutations()
  const [modelIdCopied, copyModelId] = useCopyToClipboard()
  // Keep the last opened model around so `PageSidePanel`'s exit animation has stable content
  // after the parent clears its `editingModel` selection on close.
  const previousModelRef = useRef<Model | null>(modelProp)
  if (modelProp) {
    previousModelRef.current = modelProp
  }
  const model = modelProp ?? previousModelRef.current
  const [defaultEffort, setDefaultEffort] = useState<Model['userDefaultReasoningEffort']>()
  const effortOptions = (model?.reasoning?.selectableEfforts ?? []).filter(
    (effort) => effort !== 'none' && effort !== 'auto'
  )
  const selectedEffort =
    defaultEffort === 'none' || defaultEffort === 'auto'
      ? defaultEffort
      : defaultEffort && nearestThinkingOption(defaultEffort, effortOptions)
  const catalogDefaultEffort =
    model?.userDefaultReasoningEffort === undefined ? model?.reasoning?.defaultEffort : undefined
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const pendingLabels = useRef<AutoSaveQueueItem | null>(null)
  const [endpointTypes, setEndpointTypes] = useState<EndpointType[]>([])
  const [purposeFields, setPurposeFields] = useState<ModelPurposeFields>({})
  const [showMoreSettings, setShowMoreSettings] = useState(true)
  const [classification, setClassification] = useState<ModelClassificationState>(() => getInitialModelClassification())
  const [supportsStreaming, setSupportsStreaming] = useState<Model['supportsStreaming']>(true)
  const [proModeHarness, setProModeHarness] = useState<Model['proModeHarness']>()
  const [contextWindow, setContextWindow] = useState<number | null>(null)
  const [maxInputTokens, setMaxInputTokens] = useState<number | null>(null)
  const [maxOutputTokens, setMaxOutputTokens] = useState<number | null>(null)
  const [pricing, setPricing] = useState<Model['pricing']>()
  const [initializedModel, setInitializedModel] = useState<Model | null>(null)
  const autoSavePendingItemsRef = useRef(new Map<string, AutoSaveQueueItem>())
  const autoSaveRunningRef = useRef(false)

  const mode: ModelDrawerMode = provider ? getModelDrawerMode(provider) : 'legacy'
  const providerChatEndpointTypes = provider ? getProviderChatEndpointTypes(provider) : []
  const defaultChatEndpoint = providerChatEndpointTypes[0]
  const modelPurpose = inferModelPurpose(purposeFields)
  const chatEndpointType = getInitialChatEndpointType(purposeFields, defaultChatEndpoint)
  const apiModelId = useMemo(() => (model ? getModelApiId(model) : ''), [model])
  const savedClassification = useMemo(() => getInitialModelClassification(model), [model])
  const hasClassificationChanges = !areModelClassificationsEqual(classification, savedClassification)

  useLayoutEffect(() => {
    if (!open || !model) {
      return
    }

    setDefaultEffort(model.userDefaultReasoningEffort)
    setName(model.name)
    setGroup(model.group ?? '')
    setEndpointTypes(model.endpointTypes?.length ? [...model.endpointTypes] : [])
    setPurposeFields({
      endpointTypes: model.endpointTypes,
      capabilities: model.capabilities,
      inputModalities: model.inputModalities,
      outputModalities: model.outputModalities
    })
    setShowMoreSettings(true)
    setClassification(getInitialModelClassification(model))
    setSupportsStreaming(model.supportsStreaming)
    setProModeHarness(model.proModeHarness)
    setContextWindow(model.contextWindow ?? null)
    setMaxInputTokens(model.maxInputTokens ?? null)
    setMaxOutputTokens(model.maxOutputTokens ?? null)
    setPricing(model.pricing)
    setInitializedModel(model)
  }, [model, open])

  const handleUpdateModel = useCallback(
    async ({ providerId, modelId, patch }: AutoSaveQueueItem) => {
      await updateModel(providerId, modelId, patch)
    },
    [updateModel]
  )

  const buildPatch = useCallback(
    (overrides?: BuildPatchOverrides): UpdateModelDto => {
      if (!model) {
        return {}
      }

      const hasEndpointTypesOverride = overrides != null && Object.hasOwn(overrides, 'endpointTypes')
      const hasPurposeFieldsOverride = overrides != null && Object.hasOwn(overrides, 'purposeFields')
      const hasPricingOverride = overrides != null && Object.hasOwn(overrides, 'pricing')
      const hasContextWindowOverride = overrides != null && Object.hasOwn(overrides, 'contextWindow')
      const hasMaxInputTokensOverride = overrides != null && Object.hasOwn(overrides, 'maxInputTokens')
      const hasMaxOutputTokensOverride = overrides != null && Object.hasOwn(overrides, 'maxOutputTokens')
      const nextContextWindow = hasContextWindowOverride ? overrides?.contextWindow : contextWindow
      const nextMaxInputTokens = hasMaxInputTokensOverride ? overrides?.maxInputTokens : maxInputTokens
      const nextMaxOutputTokens = hasMaxOutputTokensOverride ? overrides?.maxOutputTokens : maxOutputTokens
      const nextPurposeFields = overrides?.purposeFields ?? purposeFields
      const nextClassification = overrides?.classification
      const shouldApplyPurpose = mode === 'purpose' && (hasPurposeFieldsOverride || nextClassification != null)
      const effectiveClassification = nextClassification ?? classification
      const classifiedCapabilities =
        shouldApplyPurpose || nextClassification
          ? buildModelCapabilities(model.capabilities ?? [], effectiveClassification)
          : undefined
      const classifiedInputModalities =
        shouldApplyPurpose || nextClassification
          ? buildModelInputModalities(model.inputModalities ?? [], effectiveClassification)
          : undefined
      const resolvedPurposeFields =
        shouldApplyPurpose && classifiedCapabilities && classifiedInputModalities
          ? applyModelPurpose(
              {
                ...nextPurposeFields,
                capabilities: classifiedCapabilities,
                inputModalities: classifiedInputModalities
              },
              inferModelPurpose(nextPurposeFields),
              {
                previousPurpose: inferModelPurpose(nextPurposeFields),
                chatEndpointType: getInitialChatEndpointType(nextPurposeFields, defaultChatEndpoint)
              }
            )
          : null

      return {
        ...(overrides?.reasoning ? { reasoning: overrides.reasoning } : {}),
        ...(hasPurposeFieldsOverride && resolvedPurposeFields
          ? { endpointTypes: [...resolvedPurposeFields.endpointTypes] }
          : hasEndpointTypesOverride
            ? {
                endpointTypes:
                  mode === 'endpoint-types' || providerId === 'openrouter'
                    ? [...(overrides.endpointTypes ?? [])]
                    : undefined
              }
            : {}),
        ...(resolvedPurposeFields
          ? {
              capabilities: resolvedPurposeFields.capabilities,
              inputModalities: resolvedPurposeFields.inputModalities
            }
          : nextClassification && classifiedCapabilities && classifiedInputModalities
            ? {
                capabilities: classifiedCapabilities,
                inputModalities: classifiedInputModalities
              }
            : {}),
        ...(hasPurposeFieldsOverride && resolvedPurposeFields
          ? { outputModalities: resolvedPurposeFields.outputModalities }
          : {}),
        ...(overrides?.supportsStreaming !== undefined && { supportsStreaming: overrides.supportsStreaming }),
        ...(overrides?.proModeHarness !== undefined ? { proModeHarness: overrides.proModeHarness } : {}),
        ...(hasContextWindowOverride && nextContextWindow !== undefined ? { contextWindow: nextContextWindow } : {}),
        ...(hasMaxInputTokensOverride && nextMaxInputTokens !== undefined
          ? { maxInputTokens: nextMaxInputTokens }
          : {}),
        ...(hasMaxOutputTokensOverride && nextMaxOutputTokens !== undefined
          ? { maxOutputTokens: nextMaxOutputTokens }
          : {}),
        ...(hasPricingOverride ? { pricing: overrides.pricing } : {})
      }
    },
    [
      contextWindow,
      maxInputTokens,
      maxOutputTokens,
      mode,
      model,
      providerId,
      purposeFields,
      classification,
      defaultChatEndpoint
    ]
  )

  const processAutoSaveQueue = useCallback(async () => {
    if (autoSaveRunningRef.current) {
      return
    }

    autoSaveRunningRef.current = true
    try {
      while (autoSavePendingItemsRef.current.size > 0) {
        const [key, item] = autoSavePendingItemsRef.current.entries().next().value!
        autoSavePendingItemsRef.current.delete(key)

        try {
          await handleUpdateModel(item)
        } catch {
          toast.error(t('common.error'))
        }
      }
    } finally {
      autoSaveRunningRef.current = false
    }
  }, [handleUpdateModel, t])

  const enqueueSave = useCallback(
    (item: AutoSaveQueueItem) => {
      const queueKey = `${item.providerId}/${item.modelId}`
      const pendingItem = autoSavePendingItemsRef.current.get(queueKey)
      autoSavePendingItemsRef.current.set(
        queueKey,
        pendingItem ? { ...item, patch: { ...pendingItem.patch, ...item.patch } } : item
      )
      void processAutoSaveQueue()
    },
    [processAutoSaveQueue]
  )

  const autoSave = useCallback(
    (overrides: BuildPatchOverrides) => {
      if (model) enqueueSave({ ...parseUniqueModelId(model.id), patch: buildPatch(overrides) })
    },
    [buildPatch, enqueueSave, model]
  )

  const editLabel = (field: 'name' | 'group', value: string) => {
    if (!model) return
    if (field === 'name') setName(value)
    else setGroup(value)
    pendingLabels.current = {
      ...parseUniqueModelId(model.id),
      patch: { ...pendingLabels.current?.patch, [field]: value || model[field] }
    }
  }

  const commitLabels = useCallback(() => {
    const edit = pendingLabels.current
    if (edit) {
      pendingLabels.current = null
      enqueueSave(edit)
    }
  }, [enqueueSave])

  const commitLabelsOnExit = useEffectEvent(commitLabels)
  useLayoutEffect(() => () => commitLabelsOnExit(), [model?.id, open])

  const handlePricingCommit = useCallback(
    (pricing: NonNullable<Model['pricing']>) => {
      setPricing(pricing)
      autoSave({ pricing })
    },
    [autoSave]
  )

  const commitClassification = useCallback(
    (next: ModelClassificationState) => {
      setClassification(next)
      autoSave({ classification: next })
    },
    [autoSave]
  )

  const handlePrimaryTypeChange = useCallback(
    (primaryType: ModelPrimaryType) => {
      commitClassification({ ...classification, primaryType })
    },
    [classification, commitClassification]
  )

  const handleToggleCapability = useCallback(
    (capability: ModelCapabilityToggle) => {
      const capabilities = new Set(classification.capabilities)
      if (capabilities.has(capability)) {
        capabilities.delete(capability)
      } else {
        capabilities.add(capability)
      }
      commitClassification({ ...classification, capabilities })
    },
    [classification, commitClassification]
  )

  const handleToggleInputModality = useCallback(
    (modality: ModelInputModality) => {
      const inputModalities = new Set(classification.inputModalities)
      if (inputModalities.has(modality)) {
        inputModalities.delete(modality)
      } else {
        inputModalities.add(modality)
      }
      commitClassification({ ...classification, inputModalities })
    },
    [classification, commitClassification]
  )

  const handleResetClassification = useCallback(() => {
    const nextClassification = {
      ...savedClassification,
      capabilities: new Set(savedClassification.capabilities),
      inputModalities: new Set(savedClassification.inputModalities)
    }
    setClassification(nextClassification)
    autoSave({ classification: nextClassification })
  }, [autoSave, savedClassification])

  if (!provider || !model) {
    return <ProviderSettingsDrawer open={open} onClose={onClose} title={t('models.edit')} />
  }

  if (initializedModel !== model) {
    return <ProviderSettingsDrawer open={open} onClose={onClose} title={t('models.edit')} />
  }

  const modelForProMode = { ...model, endpointTypes, supportsStreaming: supportsStreaming ?? false, proModeHarness }
  const proModeTag = getProModeDisplayTag(modelForProMode, provider)
  const canConfigurePro = canConfigureProModeHarness(provider, modelForProMode)

  return (
    <ProviderSettingsDrawer open={open} onClose={onClose} title={t('models.edit')}>
      <form
        id="provider-settings-model-edit-form"
        data-testid="provider-settings-model-edit-drawer-content"
        className="flex min-h-0 flex-col gap-4 py-0"
        onSubmit={(event) => event.preventDefault()}>
        <ProviderSection className={drawerClasses.section}>
          <div className={drawerClasses.fieldList}>
            <ModelBasicFields
              values={{
                modelId: apiModelId,
                name,
                group,
                contextWindow,
                maxInputTokens,
                maxOutputTokens,
                endpointTypes
              }}
              showEndpointType={mode === 'endpoint-types'}
              endpointTypeControl="chips"
              modelIdDisabled
              modelIdAction={
                <button
                  type="button"
                  aria-label={t('message.copied')}
                  className={fieldClasses.inputActionButton}
                  onClick={() => {
                    void copyModelId(apiModelId)
                  }}>
                  {modelIdCopied ? <Check size={14} className="text-success" /> : <CopyIcon size={14} />}
                </button>
              }
              onModelIdChange={(value) => {
                setName(value)
                setGroup(getDefaultGroupName(value))
              }}
              onNameChange={(value) => editLabel('name', value)}
              onNameBlur={commitLabels}
              onGroupChange={(value) => editLabel('group', value)}
              onGroupBlur={commitLabels}
              onEndpointTypesChange={(next) => {
                const nextEndpointTypes = [...next]
                setEndpointTypes(nextEndpointTypes)
                autoSave({ endpointTypes: nextEndpointTypes })
              }}
            />
            {open && providerId === 'openrouter' && modelPurpose === 'chat' && (
              <OpenRouterModelRouting
                modelId={apiModelId}
                selectedProtocol={endpointTypes[0] ?? defaultChatEndpoint}
                onProtocolChange={(type) => {
                  setEndpointTypes([type])
                  autoSave({ endpointTypes: [type] })
                }}
              />
            )}
            {mode === 'purpose' && (
              <ModelPurposeFieldsControl
                purpose={modelPurpose}
                chatEndpointType={chatEndpointType}
                chatEndpointTypes={providerChatEndpointTypes}
                onPurposeChange={(nextPurpose) => {
                  const nextPurposeFields = applyModelPurpose(purposeFields, nextPurpose, {
                    previousPurpose: modelPurpose,
                    chatEndpointType
                  })
                  const nextClassification = {
                    ...classification,
                    primaryType:
                      nextPurpose === 'chat'
                        ? classification.primaryType === 'image'
                          ? ('text' as const)
                          : classification.primaryType
                        : ('image' as const)
                  }
                  setPurposeFields(nextPurposeFields)
                  setEndpointTypes(nextPurposeFields.endpointTypes)
                  setClassification(nextClassification)
                  autoSave({ purposeFields: nextPurposeFields, classification: nextClassification })
                }}
                onChatEndpointTypeChange={(nextEndpointType) => {
                  const nextPurposeFields = applyModelPurpose(purposeFields, 'chat', {
                    previousPurpose: modelPurpose,
                    chatEndpointType: nextEndpointType
                  })
                  setPurposeFields(nextPurposeFields)
                  setEndpointTypes(nextPurposeFields.endpointTypes)
                  autoSave({ purposeFields: nextPurposeFields })
                }}
              />
            )}
          </div>
        </ProviderSection>

        <ProviderActions>
          <Button
            type="button"
            variant="ghost"
            className={drawerClasses.toggleButton}
            onClick={() => setShowMoreSettings((current) => !current)}>
            {t('settings.moresetting.label')}
            {showMoreSettings ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </Button>
        </ProviderActions>

        {showMoreSettings && (
          <ProviderSection className={drawerClasses.section}>
            <div data-testid="provider-settings-model-more-settings" className="space-y-4">
              <div className={drawerClasses.sectionCard}>
                <ModelClassificationControls
                  value={classification}
                  hasChanges={hasClassificationChanges}
                  onPrimaryTypeChange={handlePrimaryTypeChange}
                  onCapabilityToggle={handleToggleCapability}
                  onInputModalityToggle={handleToggleInputModality}
                  onReset={handleResetClassification}
                  nativePro={proModeTag === 'pro-native'}
                  proHarness={
                    canConfigurePro
                      ? {
                          enabled: proModeHarness ?? getProModeHarnessDefault(model),
                          onChange: (enabled) => {
                            setProModeHarness(enabled)
                            autoSave({ proModeHarness: enabled })
                          }
                        }
                      : undefined
                  }
                />
                <ProviderHelpText className="mt-2">
                  {t('settings.models.edit.classification_save_hint')}
                </ProviderHelpText>
              </div>

              <div className={drawerClasses.sectionCard}>
                <ModelContextWindowFields
                  contextWindow={contextWindow}
                  maxInputTokens={maxInputTokens}
                  maxOutputTokens={maxOutputTokens}
                  onContextWindowChange={setContextWindow}
                  // The committed value is passed through rather than read back
                  // from state, which has not re-rendered yet at this point.
                  onContextWindowCommit={(contextWindow) => autoSave({ contextWindow })}
                  onMaxInputTokensChange={setMaxInputTokens}
                  onMaxInputTokensCommit={(maxInputTokens) => autoSave({ maxInputTokens })}
                  onMaxOutputTokensChange={setMaxOutputTokens}
                  onMaxOutputTokensCommit={(maxOutputTokens) => autoSave({ maxOutputTokens })}
                />
              </div>

              {effortOptions.length > 0 && (
                <div className={drawerClasses.sectionCard}>
                  <ProviderField
                    title={
                      <label htmlFor="model-default-reasoning-effort">
                        {t('settings.models.edit.default_reasoning_effort')}
                      </label>
                    }
                    titleClassName={drawerClasses.fieldTitle}>
                    <Select
                      value={selectedEffort ?? 'default'}
                      onValueChange={(value) => {
                        const effort = effortOptions.find((effort) => effort === value)
                        if (value !== 'default' && effort === undefined) return
                        setDefaultEffort(effort)
                        autoSave({ reasoning: { defaultEffort: effort ?? null } })
                      }}>
                      <SelectTrigger
                        id="model-default-reasoning-effort"
                        aria-label={t('settings.models.edit.default_reasoning_effort')}
                        className={drawerClasses.selectTrigger}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={drawerClasses.selectContent}>
                        <SelectItem value="default">
                          {t('library.config.basic.default_value')}
                          {catalogDefaultEffort && ` · ${catalogDefaultEffort}`}
                        </SelectItem>
                        {(selectedEffort === 'none' || selectedEffort === 'auto') && (
                          <SelectItem value={selectedEffort}>{selectedEffort}</SelectItem>
                        )}
                        {effortOptions.map((effort) => (
                          <SelectItem key={effort} value={effort}>
                            {effort}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </ProviderField>
                </div>
              )}

              <div className={drawerClasses.switchCard}>
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[13px] leading-5 font-normal text-muted-foreground">
                      {t('settings.models.add.supported_text_delta.label')}
                    </span>
                    <Tooltip content={t('settings.models.add.supported_text_delta.tooltip')}>
                      <span className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">
                        <CircleHelp aria-hidden className="size-3" />
                      </span>
                    </Tooltip>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={t('settings.models.add.supported_text_delta.label')}
                    checked={supportsStreaming ?? false}
                    onCheckedChange={(checked) => {
                      setSupportsStreaming(checked)
                      autoSave({ supportsStreaming: checked })
                    }}
                  />
                </div>
              </div>

              <div className={drawerClasses.sectionCard}>
                <ModelPricingFields
                  key={`${providerId}:${model.id}`}
                  pricing={pricing}
                  onCommit={handlePricingCommit}
                />
              </div>
            </div>
          </ProviderSection>
        )}
      </form>
    </ProviderSettingsDrawer>
  )
}
