import { openaiResponsesSummaryWire } from '../reasoningProfiles'
import { CURRENCY } from '../schemas/enums'
import type { ServiceTierDelivery, ServiceTierRequestControl } from '../schemas/provider'
import { fixedSamplingParameterSupport } from './parameterSupports'
import { defineProvider } from './types'
import { EFFORT, modeWire } from './wires'

function serviceTier(delivery: ServiceTierDelivery): ServiceTierRequestControl {
  return {
    default: 'standard',
    options: ['standard', 'fast', 'ultrafast', 'flex'],
    wire: { delivery, values: { standard: 'default', fast: 'priority', ultrafast: 'ultrafast', flex: 'flex' } }
  }
}

export default defineProvider({
  id: 'openrouter',
  name: 'OpenRouter',
  availableInEditions: ['global'],
  // OpenRouter's usage response carries the actual billed amount, so the cost
  // engine trusts it over locally computed pricing.
  reportsActualCost: true,
  reportedCostCurrency: CURRENCY.USD,
  defaultChatEndpoint: 'openai-chat-completions',
  endpointConfigs: {
    'openai-responses': {
      adapterFamily: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1/',
      reasoningFormat: { type: 'openai-responses', wire: openaiResponsesSummaryWire },
      requestControls: { serviceTier: serviceTier({ type: 'request-body', key: 'service_tier' }) }
    },
    'anthropic-messages': {
      adapterFamily: 'anthropic',
      baseUrl: 'https://openrouter.ai/api',
      requestControls: { serviceTier: serviceTier({ type: 'request-body', key: 'service_tier' }) }
    },
    'openai-chat-completions': {
      adapterFamily: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      reasoningFormat: {
        type: 'openai-chat',
        wire: modeWire('reasoning.effort', { off: 'none', auto: EFFORT, effort: EFFORT }, { autoEffort: 'medium' })
      },
      requestControls: { serviceTier: serviceTier({ type: 'provider-option', key: 'service_tier' }) },
      modelsApiUrls: {
        default: 'https://openrouter.ai/api/v1/models',
        embedding: 'https://openrouter.ai/api/v1/embeddings/models',
        image: 'https://openrouter.ai/api/v1/images/models',
        reranker: 'https://openrouter.ai/api/v1/models?output_modalities=rerank'
      }
    },
    'openai-image-generation': {
      adapterFamily: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/'
    }
  },
  serverTools: [
    { id: 'web-search', modelScope: 'all-chat-models' },
    { id: 'url-context', modelScope: 'all-chat-models' }
  ],
  metadata: {
    website: {
      apiKey: 'https://openrouter.ai/settings/keys',
      docs: 'https://openrouter.ai/docs/quick-start',
      models: 'https://openrouter.ai/models',
      official: 'https://openrouter.ai/'
    }
  },
  modelsDevProvider: 'openrouter',
  standaloneModelIds: ['gpt-5-4-image-2'],
  modelTemplates: [
    {
      modelId: 'gpt-6-3-astra',
      capabilities: { remove: ['file-search'] },
      // OpenRouter 的 min_prompt_tokens 包含 272000 本身，标准费率沿用基础模型。
      pricing: {
        inputTokenTiers: [
          {
            minInputTokens: 272000,
            input: { currency: 'USD', perMillionTokens: 16 },
            cacheRead: { currency: 'USD', perMillionTokens: 0.8 },
            cacheWrite: { currency: 'USD', perMillionTokens: 20 },
            output: { currency: 'USD', perMillionTokens: 60 }
          }
        ]
      },
      requestControls: { serviceTier: { options: ['standard', 'fast'] } }
    },
    // OpenRouter owns this moving router alias; DeepSeek does not publish it as
    // a model. Actual usage cost is authoritative, so omit a static alias price.
    { modelId: 'deepseek-v4-flash-latest', name: 'DeepSeek V4 Flash Latest', pricing: undefined },
    {
      modelId: 'gpt-5-4-image-2',
      name: 'OpenAI: GPT-5.4 Image 2',
      ownedBy: 'openrouter'
    },
    // OpenRouter forwards sampling params verbatim, so the Moonshot fixed lock reaches
    // these SKUs through it; declaring it makes the app omit instead of surfacing the 400.
    ...['kimi-k2-5', 'kimi-k2-6', 'kimi-k2-7-code', 'kimi-k3', 'kimi-latest'].map((modelId) => ({
      modelId,
      parameterSupport: fixedSamplingParameterSupport
    }))
  ]
})
