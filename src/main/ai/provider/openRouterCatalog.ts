import * as z from 'zod'

import { loggerService } from '@logger'
import type { Model, ModelCapability, RuntimeModelPricing } from '@shared/data/types/model'
import { MODALITY, MODEL_CAPABILITY, REASONING_EFFORT } from '@shared/data/types/model'

import { customFetch } from '../utils/customFetch'

const logger = loggerService.withContext('OpenRouterCatalog')
export const OPENROUTER_CATALOG_URL = 'https://openrouter.ai/api/v1/models'
const CATALOG_REUSE_MS = 30_000
const liveModalities = [MODALITY.TEXT, MODALITY.IMAGE, MODALITY.AUDIO, MODALITY.VIDEO]
const effortOrder = [
  REASONING_EFFORT.MINIMAL,
  REASONING_EFFORT.LOW,
  REASONING_EFFORT.MEDIUM,
  REASONING_EFFORT.HIGH,
  REASONING_EFFORT.XHIGH,
  REASONING_EFFORT.MAX,
  REASONING_EFFORT.ULTRA
]

const limit = z.number().int().positive().nullish()
const rates = z.object({
  prompt: z.string().optional(),
  completion: z.string().optional(),
  input_cache_read: z.string().optional(),
  input_cache_write: z.string().optional()
})
const modelEntry = z.object({
  name: z.string().optional(),
  architecture: z.object({
    input_modalities: z.array(z.string()),
    output_modalities: z.array(z.string())
  }),
  endpoints: z.array(z.string()).optional(),
  supported_parameters: z.array(z.string()).optional(),
  reasoning: z
    .object({
      mandatory: z.boolean().optional(),
      supported_efforts: z.array(z.string()).optional(),
      default_effort: z.string().nullish()
    })
    .nullish(),
  context_length: limit,
  top_provider: z
    .object({
      max_prompt_tokens: limit,
      max_completion_tokens: limit
    })
    .nullish(),
  pricing: rates
    .extend({
      overrides: z.array(rates.extend({ min_prompt_tokens: limit })).optional()
    })
    .nullish()
})
const catalogResponse = z.object({ data: z.array(z.looseObject({ id: z.string() })) })

type Metadata = Partial<
  Pick<
    Model,
    | 'name'
    | 'capabilities'
    | 'inputModalities'
    | 'outputModalities'
    | 'contextWindow'
    | 'maxInputTokens'
    | 'maxOutputTokens'
    | 'reasoning'
    | 'pricing'
  >
>
type Catalog = Map<string, Metadata>
let catalog: { entries: Catalog; readAt: number } | undefined
let pendingCatalog: Promise<Catalog> | undefined

function price(value: string | undefined) {
  const amount = Number(value?.trim() || undefined)
  if (Number.isFinite(amount) && amount >= 0) {
    return { currency: 'USD' as const, perMillionTokens: amount * 1_000_000 }
  }
  return undefined
}

function mapRates(entry: z.infer<typeof rates>) {
  const input = price(entry.prompt)
  const output = price(entry.completion)
  if (!input || !output) return undefined
  return { input, output, cacheRead: price(entry.input_cache_read), cacheWrite: price(entry.input_cache_write) }
}

function mapPricing(entry: NonNullable<z.infer<typeof modelEntry>['pricing']>): RuntimeModelPricing | undefined {
  const base = mapRates(entry)
  if (!base) return undefined
  const inputTokenTiers = (entry.overrides ?? [])
    .flatMap((tier) => {
      const tierRates = mapRates(tier)
      return tierRates && tier.min_prompt_tokens ? [{ minInputTokens: tier.min_prompt_tokens, ...tierRates }] : []
    })
    .sort((a, b) => a.minInputTokens - b.minInputTokens)
  return inputTokenTiers.length ? { ...base, inputTokenTiers } : base
}

function mapMetadata(entry: z.infer<typeof modelEntry>): Metadata | undefined {
  const { input_modalities: inputs, output_modalities: outputs } = entry.architecture
  if (
    !entry.endpoints?.includes('/api/v1/chat/completions') ||
    !inputs.includes(MODALITY.TEXT) ||
    outputs.length !== 1 ||
    outputs[0] !== MODALITY.TEXT
  )
    return undefined

  const parameters = entry.supported_parameters ?? []
  const advertisedEfforts = entry.reasoning?.supported_efforts ?? []
  const values = effortOrder.filter((effort) => advertisedEfforts.includes(effort))
  const defaultEffort = values.find((effort) => effort === entry.reasoning?.default_effort)
  const canToggle = entry.reasoning?.mandatory !== true && advertisedEfforts.includes(REASONING_EFFORT.NONE)
  const controls: NonNullable<NonNullable<Model['reasoning']>['controls']> = []
  if (values.length) controls.push({ kind: 'effort', values, default: defaultEffort })
  if (canToggle) controls.push({ kind: 'toggle' })

  const capabilities: ModelCapability[] = []
  if (entry.reasoning || parameters.includes('reasoning')) capabilities.push(MODEL_CAPABILITY.REASONING)
  if (parameters.includes('tools')) capabilities.push(MODEL_CAPABILITY.FUNCTION_CALL)
  if (inputs.includes(MODALITY.IMAGE)) capabilities.push(MODEL_CAPABILITY.IMAGE_RECOGNITION)
  if (inputs.includes(MODALITY.AUDIO)) capabilities.push(MODEL_CAPABILITY.AUDIO_RECOGNITION)
  if (inputs.includes(MODALITY.VIDEO)) capabilities.push(MODEL_CAPABILITY.VIDEO_RECOGNITION)
  if (inputs.includes('file')) capabilities.push(MODEL_CAPABILITY.FILE_INPUT)
  if (parameters.includes('structured_outputs')) capabilities.push(MODEL_CAPABILITY.STRUCTURED_OUTPUT)

  return {
    name: entry.name,
    capabilities,
    inputModalities: liveModalities.filter((modality) => inputs.includes(modality)),
    outputModalities: [MODALITY.TEXT],
    contextWindow: entry.context_length ?? undefined,
    maxInputTokens: entry.top_provider?.max_prompt_tokens ?? undefined,
    maxOutputTokens: entry.top_provider?.max_completion_tokens ?? undefined,
    pricing: entry.pricing ? mapPricing(entry.pricing) : undefined,
    reasoning: controls.length
      ? { controls, selectableEfforts: canToggle ? [REASONING_EFFORT.NONE, ...values] : values, defaultEffort }
      : undefined
  }
}

export function cacheOpenRouterCatalog(data: z.infer<typeof catalogResponse>['data']): Catalog {
  const entries: Catalog = new Map()
  for (const raw of data) {
    const parsed = modelEntry.safeParse(raw)
    if (!parsed.success) continue
    const metadata = mapMetadata(parsed.data)
    if (metadata) entries.set(raw.id, metadata)
  }
  catalog = { entries, readAt: Date.now() }
  return entries
}

async function readCatalog(): Promise<Catalog> {
  const response = await customFetch(OPENROUTER_CATALOG_URL, { signal: AbortSignal.timeout(8_000) })
  if (!response.ok) throw new Error('OpenRouter model catalog HTTP ' + response.status)
  return cacheOpenRouterCatalog(catalogResponse.parse(await response.json()).data)
}

export function isOpenRouterCatalogModel(providerId: string, modelId: string): boolean {
  return providerId === 'openrouter' && modelId.includes('/') && !modelId.startsWith('@') && !modelId.endsWith(':batch')
}

export function loadOpenRouterCatalog(): Promise<Catalog> {
  if (catalog && Date.now() - catalog.readAt < CATALOG_REUSE_MS) return Promise.resolve(catalog.entries)
  pendingCatalog ??= readCatalog()
    .catch((error) => {
      logger.warn('Could not read OpenRouter model metadata', error)
      return new Map<string, Metadata>()
    })
    .finally(() => {
      pendingCatalog = undefined
    })
  return pendingCatalog
}
