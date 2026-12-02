import * as z from 'zod'

import { loggerService } from '@logger'
import type { Model, ModelCapability, RuntimeModelPricing } from '@shared/data/types/model'
import { ENDPOINT_TYPE, MODALITY, MODEL_CAPABILITY, REASONING_EFFORT } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'

import { customFetch } from '../utils/customFetch'
import { defaultHeaders } from '../utils/provider'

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
    | 'availableChatEndpoints'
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
    !openRouterChatEndpoints(entry.endpoints).length ||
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
    availableChatEndpoints: openRouterChatEndpoints(entry.endpoints),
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

export function parseOpenRouterCatalog(data: z.infer<typeof catalogResponse>['data'], url: string): Catalog {
  const entries: Catalog = new Map()
  for (const raw of data) {
    const parsed = modelEntry.safeParse(raw)
    if (!parsed.success) continue
    // 预设目录中的默认档位来自底层模型；留空时由远端预设处理。
    if (raw.id.startsWith('@preset/') && parsed.data.reasoning) parsed.data.reasoning.default_effort = null
    const metadata = mapMetadata(parsed.data)
    if (metadata) entries.set(raw.id, metadata)
  }
  if (url === OPENROUTER_CATALOG_URL)
    catalog = { entries: new Map([...entries].filter(([id]) => !id.startsWith('@preset/'))), readAt: Date.now() }
  return entries
}

export function openRouterCatalogUrl(provider: Provider): string {
  return (
    provider.endpointConfigs?.[ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]?.modelsApiUrls?.default ?? OPENROUTER_CATALOG_URL
  )
}

function openRouterChatEndpoints(paths: readonly string[] = []) {
  const protocols = [
    ['/api/v1/chat/completions', ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS],
    ['/api/v1/responses', ENDPOINT_TYPE.OPENAI_RESPONSES],
    ['/api/v1/messages', ENDPOINT_TYPE.ANTHROPIC_MESSAGES]
  ] as const
  return protocols.filter(([path]) => paths.includes(path)).map(([, type]) => type)
}

export async function getOpenRouterRoutes(provider: Provider, modelId: string) {
  const url = openRouterCatalogUrl(provider)
  const headers = defaultHeaders(provider)
  const read = async (target: string) => {
    const response = await customFetch(target, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error('OpenRouter catalog HTTP ' + response.status)
    return response.json()
  }
  const rows = catalogResponse.parse(await read(url)).data
  const model = rows.find((row) => row.id === modelId)
  const protocols = openRouterChatEndpoints(z.array(z.string()).optional().parse(model?.endpoints))
  if (!model?.endpoints) return { protocols: [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS], upstreams: [] }
  if (!protocols.length) return { protocols, upstreams: [] }
  let targets = [modelId]
  let only: string[] | undefined
  let ignore: string[] | undefined
  if (modelId.startsWith('@preset/')) {
    const result = await read(new URL('presets/' + encodeURIComponent(modelId.slice(8)), url).href)
    const config = z
      .object({
        model: z.string().optional(),
        models: z.array(z.string()).optional(),
        provider: z.object({ only: z.array(z.string()).optional(), ignore: z.array(z.string()).optional() }).nullish()
      })
      .parse(result.data.designated_version.config)
    targets = [...new Set([...(config.model ? [config.model] : []), ...(config.models ?? [])])]
    only = config.provider?.only?.map((slug) => slug.toLowerCase())
    ignore = config.provider?.ignore?.map((slug) => slug.toLowerCase())
  }
  const routes = await Promise.all(
    targets.map(async (target) => {
      const path = 'models/' + target.split('/').map(encodeURIComponent).join('/') + '/endpoints'
      const result = await read(new URL(path, url).href)
      const endpoints = z
        .array(z.object({ tag: z.string(), provider_name: z.string(), status: z.number() }))
        .parse(result.data.endpoints)
      const upstreams = new Map<string, string>()
      for (const ep of endpoints) {
        if (ep.status !== 0) continue
        const tag = ep.tag.toLowerCase()
        const matches = (slug: string) => tag === slug || tag.startsWith(slug + '/')
        if (ignore?.some(matches) || (only?.length && !only.some(matches))) continue
        const base = tag.split('/')[0]
        const slug = only?.find(matches) ?? base
        upstreams.set(slug, slug === base ? ep.provider_name : ep.tag)
      }
      return upstreams
    })
  )
  const upstreams = [...(routes[0] ?? [])]
    .filter(([id]) => routes.every((route) => route.has(id)))
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { protocols, upstreams }
}

async function readOpenRouterCatalog(provider?: Provider): Promise<Catalog> {
  const url = provider ? openRouterCatalogUrl(provider) : OPENROUTER_CATALOG_URL
  const response = await customFetch(url, {
    headers: provider ? defaultHeaders(provider) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(8_000)
  })
  if (!response.ok) throw new Error('OpenRouter model catalog HTTP ' + response.status)
  return parseOpenRouterCatalog(catalogResponse.parse(await response.json()).data, url)
}

export function isOpenRouterCatalogModel(providerId: string, modelId: string): boolean {
  return providerId === 'openrouter' && modelId.includes('/') && !modelId.startsWith('@') && !modelId.endsWith(':batch')
}

export function loadOpenRouterCatalog(provider?: Provider): Promise<Catalog> {
  if (!provider && catalog && Date.now() - catalog.readAt < CATALOG_REUSE_MS) return Promise.resolve(catalog.entries)
  if (!provider && pendingCatalog) return pendingCatalog
  const request = readOpenRouterCatalog(provider).catch((error) => {
    logger.warn('Could not read OpenRouter model metadata', error)
    return new Map<string, Metadata>()
  })
  if (provider) return request
  pendingCatalog = request.finally(() => {
    pendingCatalog = undefined
  })
  return pendingCatalog
}
