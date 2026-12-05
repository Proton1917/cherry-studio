import type { ModelConfig } from './schemas/model'
import type { ProviderModelOverride } from './schemas/provider-models'
import { colonVariantTagToHyphen, extractParameterSize, normalizeModelId } from './utils/normalize'

export class ModelIndex {
  private modelById: Map<string, ModelConfig> = new Map()
  private modelByNormId: Map<string, ModelConfig> = new Map()
  private modelBySizedNorm: Map<string, ModelConfig> = new Map()
  constructor(models: readonly ModelConfig[]) {
    for (const m of models) {
      this.modelById.set(m.id, m)
      const nid = normalizeModelId(m.id)
      if (!this.modelByNormId.has(nid)) {
        this.modelByNormId.set(nid, m)
      }
      const sid = normalizeModelId(m.id, { keepParameterSize: true })
      if (!this.modelBySizedNorm.has(sid)) {
        this.modelBySizedNorm.set(sid, m)
      }
    }
  }

  findModel(modelId: string): ModelConfig | null {
    const exact = this.modelById.get(modelId)
    if (exact) return exact
    if (colonVariantTagToHyphen(modelId) !== modelId) {
      return this.modelBySizedNorm.get(normalizeModelId(modelId, { keepParameterSize: true })) ?? null
    }
    const sizedModelId = normalizeModelId(modelId, { keepParameterSize: true })
    const sizedHit = this.modelBySizedNorm.get(sizedModelId)
    if (sizedHit) return sizedHit
    if (extractParameterSize(sizedModelId)) return null
    return this.modelByNormId.get(normalizeModelId(modelId)) ?? null
  }
}

export class ProviderModelIndex {
  private readonly providers = new Map<string, { overrides: ProviderModelOverride[]; lookup?: ProviderModelLookup }>()

  constructor(overrides: readonly ProviderModelOverride[]) {
    for (const override of overrides) {
      let provider = this.providers.get(override.providerId)
      if (!provider) {
        provider = { overrides: [] }
        this.providers.set(override.providerId, provider)
      }
      provider.overrides.push(override)
    }
  }

  findOverride(providerId: string, modelId: string): ProviderModelOverride | null {
    const provider = this.providers.get(providerId)
    if (!provider) return null
    const lookup = (provider.lookup ??= new ProviderModelLookup(provider.overrides))
    return lookup.findOverride(modelId)
  }

  getOverridesForProvider(providerId: string): ProviderModelOverride[] {
    return this.providers.get(providerId)?.overrides ?? []
  }
}

class ProviderModelLookup {
  private overrideByKey: Map<string, ProviderModelOverride> = new Map()
  private overrideByNormKey: Map<string, ProviderModelOverride> = new Map()
  private overrideBySizedNormKey: Map<string, ProviderModelOverride> = new Map()
  private overrideByApiKey: Map<string, ProviderModelOverride> = new Map()
  private overrideByNormApiKey: Map<string, ProviderModelOverride> = new Map()
  private overrideBySizedNormApiKey: Map<string, ProviderModelOverride> = new Map()

  constructor(overrides: readonly ProviderModelOverride[]) {
    for (const pm of overrides) {
      // 同一模型存在日期变体时，精确模型 ID 优先匹配标准 API ID。
      if (!this.overrideByKey.has(pm.modelId) || pm.apiModelId === pm.modelId) {
        this.overrideByKey.set(pm.modelId, pm)
      }
      const normKey = normalizeModelId(pm.modelId)
      if (!this.overrideByNormKey.has(normKey)) {
        this.overrideByNormKey.set(normKey, pm)
      }
      const sizedNormKey = normalizeModelId(pm.modelId, { keepParameterSize: true })
      if (!this.overrideBySizedNormKey.has(sizedNormKey) || pm.apiModelId === pm.modelId) {
        this.overrideBySizedNormKey.set(sizedNormKey, pm)
      }
      if (pm.apiModelId) {
        this.overrideByApiKey.set(pm.apiModelId, pm)
        const normApiKey = normalizeModelId(pm.apiModelId)
        if (!this.overrideByNormApiKey.has(normApiKey)) {
          this.overrideByNormApiKey.set(normApiKey, pm)
        }
        const sizedNormApiKey = normalizeModelId(pm.apiModelId, { keepParameterSize: true })
        if (!this.overrideBySizedNormApiKey.has(sizedNormApiKey)) {
          this.overrideBySizedNormApiKey.set(sizedNormApiKey, pm)
        }
      }
    }
  }

  findOverride(modelId: string): ProviderModelOverride | null {
    // 精确 API ID 优先于可能匹配其他参数规模的归一化 ID。
    const exact = this.overrideByKey.get(modelId) ?? this.overrideByApiKey.get(modelId)
    if (exact) return exact

    const sizedModelId = normalizeModelId(modelId, { keepParameterSize: true })
    const sizedHit = this.overrideBySizedNormKey.get(sizedModelId) ?? this.overrideBySizedNormApiKey.get(sizedModelId)
    if (sizedHit) return sizedHit
    if (extractParameterSize(sizedModelId)) return null

    const normKey = normalizeModelId(modelId)
    return this.overrideByNormKey.get(normKey) ?? this.overrideByNormApiKey.get(normKey) ?? null
  }
}
