import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { inferReasoningControls } from '../patterns/reasoning-heuristics'
import { isServerToolModelEligible } from '../patterns/serverToolModelEligibility'
import { RegistryLoader } from '../registry-loader'
import { buildParamsSchema } from '../utils/buildParamsSchema'

const dataDir = join(fileURLToPath(import.meta.url), '..', '..', '..', 'data')
const loader = new RegistryLoader({
  models: join(dataDir, 'models.json'),
  providers: join(dataDir, 'providers.json'),
  providerModels: join(dataDir, 'provider-models.json')
})

describe('OpenAI catalog', () => {
  it('omits unsupported top_p from GPT 5.6 Luna request parameters', () => {
    const model = loader.findModel('openai/gpt-5.6-luna')

    expect(model).not.toBeNull()
    expect(model?.parameterSupport?.topP.supported).toBe(false)
  })

  it('resolves GPT-6.3 Astra with native audio, fixed efforts and the OpenAI long-context threshold', () => {
    expect(loader.findModel('gpt-6.3-astra')).toMatchObject({
      id: 'gpt-6-3-astra',
      name: 'GPT-6.3 Astra',
      contextWindow: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      inputModalities: ['text', 'image', 'audio'],
      capabilities: expect.arrayContaining(['audio-recognition', 'function-call', 'reasoning']),
      pricing: {
        input: { perMillionTokens: 8 },
        cacheRead: { perMillionTokens: 0.4 },
        cacheWrite: { perMillionTokens: 10 },
        output: { perMillionTokens: 40 },
        inputTokenTiers: [
          {
            minInputTokens: 272001,
            input: { perMillionTokens: 16 },
            cacheRead: { perMillionTokens: 0.8 },
            cacheWrite: { perMillionTokens: 20 },
            output: { perMillionTokens: 60 }
          }
        ]
      },
      reasoning: {
        controls: [{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' }]
      }
    })
    expect(loader.findOverride('openai', 'gpt-6.3-astra')).toMatchObject({
      apiModelId: 'gpt-6.3-astra',
      endpointTypes: ['openai-responses'],
      supportsFastMode: true
    })
    expect(isServerToolModelEligible('gpt-6.3-astra', 'openai', 'web-search')).toBe(true)
  })

  it('uses the OpenRouter Astra offer, including its minimum long-context token count and service tiers', () => {
    expect(loader.findOverride('openrouter', 'openai/gpt-6.3-astra')).toMatchObject({
      apiModelId: 'openai/gpt-6.3-astra',
      modelId: 'gpt-6-3-astra',
      pricing: {
        inputTokenTiers: [{ minInputTokens: 272000, input: { perMillionTokens: 16 }, output: { perMillionTokens: 60 } }]
      },
      requestControls: { serviceTier: { options: ['standard', 'fast'] } },
      reasoningContracts: {
        'openai-chat-completions': {
          support: { defaultEffort: 'medium', supportedEfforts: ['max', 'xhigh', 'high', 'medium', 'low'] }
        }
      }
    })
  })

  it.each([
    ['astra', 8, 0.4, 10, 40],
    ['sol', 2, 0.1, 2.5, 10]
  ])('resolves GPT-6.2 %s with its API limits and prices', (variant, input, cacheRead, cacheWrite, output) => {
    const apiModelId = `gpt-6.2-${variant}`
    expect(loader.findModel(apiModelId)).toMatchObject({
      name: `GPT-6.2 ${variant === 'astra' ? 'Astra' : 'Sol'}`,
      ownedBy: 'openai',
      contextWindow: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      endpointTypes: ['openai-responses'],
      capabilities: expect.arrayContaining([
        'reasoning',
        'function-call',
        'image-recognition',
        'structured-output',
        'file-search'
      ]),
      pricing: {
        input: { perMillionTokens: input },
        cacheRead: { perMillionTokens: cacheRead },
        cacheWrite: { perMillionTokens: cacheWrite },
        output: { perMillionTokens: output },
        inputTokenTiers: [
          {
            minInputTokens: 272001,
            input: { perMillionTokens: input * 2 },
            cacheRead: { perMillionTokens: cacheRead * 2 },
            cacheWrite: { perMillionTokens: cacheWrite * 2 },
            output: { perMillionTokens: output * 1.5 }
          }
        ]
      },
      parameterSupport: { temperature: { supported: false }, topP: { supported: false } },
      reasoning: {
        controls: [{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' }]
      }
    })
    expect(isServerToolModelEligible(apiModelId, 'openai', 'web-search')).toBe(true)
  })

  it.each([
    'gpt-6.3-astra',
    'gpt-6-3-astra',
    'openai/gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6-2-astra',
    'openai/gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6-2-sol',
    'openai/gpt-6.2-sol'
  ])('does not offer rejected reasoning efforts for custom model %s', (id) => {
    expect(inferReasoningControls(id)).toEqual([{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }])
  })

  it('resolves GPT-6.1 Terra with official API pricing, limits, and reasoning', () => {
    expect(loader.findModel('gpt-6.1-terra')).toMatchObject({
      name: 'GPT-6.1 Terra',
      ownedBy: 'openai',
      contextWindow: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      endpointTypes: ['openai-responses'],
      capabilities: expect.arrayContaining([
        'reasoning',
        'function-call',
        'image-recognition',
        'structured-output',
        'file-search'
      ]),
      pricing: {
        input: { currency: 'USD', perMillionTokens: 1 },
        cacheRead: { currency: 'USD', perMillionTokens: 0.05 },
        cacheWrite: { currency: 'USD', perMillionTokens: 1.25 },
        output: { currency: 'USD', perMillionTokens: 5 }
      },
      parameterSupport: {
        temperature: { supported: false },
        topP: { supported: false },
        topK: { supported: false },
        frequencyPenalty: false,
        presencePenalty: false,
        stopSequences: false
      },
      reasoning: {
        controls: [{ kind: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' }]
      }
    })
    expect(isServerToolModelEligible('gpt-6.1-terra', 'openai', 'web-search')).toBe(true)
  })

  it.each(['gpt-6.1-terra', 'gpt-6-1-terra', 'openai/gpt-6.1-terra'])(
    'infers the API reasoning ladder for custom model %s',
    (id) => {
      expect(inferReasoningControls(id)).toEqual([
        { kind: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }
      ])
    }
  )

  it.each(['flare', 'sunburst'])('resolves GPT Image 2.6 %s for generation and editing', (variant) => {
    const apiModelId = `gpt-image-2.6-${variant}`
    const model = loader.findModel(apiModelId)
    expect(model).toMatchObject({
      ownedBy: 'openai',
      capabilities: ['image-recognition', 'image-generation'],
      inputModalities: ['text', 'image'],
      outputModalities: ['image'],
      endpointTypes: ['openai-image-generation', 'openai-image-edit']
    })
    expect(loader.findOverride('openai', apiModelId)).toMatchObject({
      apiModelId,
      endpointTypes: ['openai-image-generation', 'openai-image-edit']
    })
    expect(model?.imageGeneration?.modes.generate?.supports?.frameCount).toMatchObject({ min: 2, max: 16, default: 9 })
    for (const mode of ['generate', 'edit'] as const) {
      const support = model?.imageGeneration
      expect(support?.modes[mode]?.supports?.outputFormat).toMatchObject({ options: ['png', 'jpeg', 'webp', 'gif'] })
      expect(support?.modes[mode]?.supports?.frameDurationMs).toMatchObject({ min: 20, max: 655350 })
      expect(support?.modes[mode]?.supports).toMatchObject({
        quality: { type: 'enum', options: ['auto', 'low', 'medium', 'high'] },
        size: { type: 'enum', options: ['auto', '1024x1024', '1536x1024', '1024x1536'] },
        background: { type: 'enum', options: ['auto', 'transparent', 'opaque'] },
        numImages: { type: 'range', min: 1, max: 10, default: 1 }
      })
      expect(
        buildParamsSchema(support, mode).parse({ quality: 'low', size: '1536x1024', background: 'transparent' })
      ).toMatchObject({ quality: 'low', size: '1536x1024', background: 'transparent' })
    }
  })

  it.each(['gpt-image-2-5-flare', 'gpt-image-2-5-sunburst'])(
    'offers only generate quality and size for %s within the API limits',
    (id) => {
      const support = loader.findModel(id)?.imageGeneration
      expect(support).toBeDefined()
      if (!support) throw new Error('Expected image generation support')
      expect(Object.keys(support.modes)).toEqual(['generate'])
      const supports = support.modes.generate?.supports
      if (!supports) throw new Error('Expected generate support')
      expect(Object.keys(supports).sort()).toEqual(['quality', 'size'])
      expect(supports.quality).toEqual({ type: 'enum', options: ['auto', 'low', 'medium', 'high'] })
      expect(supports.size).toEqual({
        type: 'enum',
        render: 'chips',
        default: '1024x1024',
        options: [
          'auto',
          '1024x1024',
          '1536x1024',
          '1024x1536',
          '1536x864',
          '864x1536',
          '1536x960',
          '3840x2160',
          '2160x3840'
        ]
      })
      if (supports.quality?.type !== 'enum' || supports.size?.type !== 'enum') {
        throw new Error('Expected quality and size presets')
      }
      const schema = buildParamsSchema(support, 'generate')
      for (const quality of supports.quality.options) {
        expect(schema.parse({ quality }).quality).toBe(quality)
      }
      for (const size of supports.size.options) {
        expect(schema.parse({ size }).size).toBe(size)
        if (size === 'auto') continue
        const [width, height] = size.split('x').map(Number)
        expect(width % 16).toBe(0)
        expect(height % 16).toBe(0)
        expect(Math.max(width, height)).toBeLessThanOrEqual(3840)
        expect(width / height).toBeGreaterThanOrEqual(1 / 3)
        expect(width / height).toBeLessThanOrEqual(3)
        expect(width * height).toBeGreaterThanOrEqual(655360)
        expect(width * height).toBeLessThanOrEqual(8294400)
      }
      expect(schema.parse({ quality: 'hd' }).quality).toBeUndefined()
      expect(schema.parse({ size: '512x512' }).size).toBeUndefined()
    }
  )

  it('offers widescreen, portrait, 16:10, and 4K GPT-Image-2 sizes within the API limits', () => {
    const support = loader.findModel('gpt-image-2')?.imageGeneration
    const size = support?.modes.generate?.supports.size
    expect(size).toMatchObject({
      default: '1024x1024',
      options: expect.arrayContaining([
        'auto',
        '1024x1024',
        '1536x1024',
        '1024x1536',
        '1536x864',
        '864x1536',
        '1536x960',
        '3840x2160',
        '2160x3840'
      ])
    })
    if (size?.type !== 'enum') throw new Error('Expected size presets')
    for (const value of size.options.filter((option) => option !== 'auto')) {
      const [width, height] = value.split('x').map(Number)
      expect(width % 16).toBe(0)
      expect(height % 16).toBe(0)
      expect(Math.max(width, height)).toBeLessThanOrEqual(3840)
      expect(width / height).toBeGreaterThanOrEqual(1 / 3)
      expect(width / height).toBeLessThanOrEqual(3)
      expect(width * height).toBeGreaterThanOrEqual(655360)
      expect(width * height).toBeLessThanOrEqual(8294400)
      expect(buildParamsSchema(support, 'generate').parse({ size: value }).size).toBe(value)
    }
  })

  it.each(['gpt-image-1', 'gpt-image-1-mini'])('keeps unsupported sizes out of %s requests', (id) => {
    const support = loader.findModel(id)?.imageGeneration
    const schema = buildParamsSchema(support, 'generate')
    expect(support?.modes.generate?.supports.size).toMatchObject({
      options: ['auto', '1024x1024', '1536x1024', '1024x1536']
    })
    expect(schema.parse({ size: '1536x864' }).size).toBeUndefined()
    expect(schema.parse({ size: '3840x2160' }).size).toBeUndefined()
  })

  it('resolves GPT-6.1 Sol with API pricing, limits, and supported reasoning', () => {
    expect(loader.findModel('gpt-6-1-sol')).toMatchObject({
      name: 'GPT-6.1 Sol',
      ownedBy: 'openai',
      contextWindow: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      endpointTypes: ['openai-responses'],
      capabilities: expect.arrayContaining([
        'reasoning',
        'function-call',
        'image-recognition',
        'structured-output',
        'file-search'
      ]),
      pricing: {
        input: { currency: 'USD', perMillionTokens: 2 },
        cacheRead: { currency: 'USD', perMillionTokens: 0.1 },
        cacheWrite: { currency: 'USD', perMillionTokens: 2.5 },
        output: { currency: 'USD', perMillionTokens: 10 }
      },
      reasoning: {
        controls: [{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' }]
      }
    })
    expect(isServerToolModelEligible('gpt-6.1-sol', 'openai', 'web-search')).toBe(true)
  })

  it.each(['gpt-6.1-sol', 'gpt-6-1-sol', 'openai/gpt-6.1-sol'])('never offers disabled reasoning for %s', (id) => {
    expect(inferReasoningControls(id)).toEqual([{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }])
  })

  it.each([
    ['gpt-6-sol', 'GPT-6 Sol', 2, 0.2, 2.5, 10],
    ['gpt-6-luna', 'GPT-6 Luna', 0.1, 0.01, 0.125, 0.5]
  ] as const)(
    'catalogs %s with official API limits, pricing, and reasoning',
    (id, name, input, cacheRead, cacheWrite, output) => {
      expect(loader.findModel(id)).toMatchObject({
        name,
        ownedBy: 'openai',
        contextWindow: 1050000,
        maxInputTokens: 922000,
        maxOutputTokens: 128000,
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        capabilities: expect.arrayContaining([
          'reasoning',
          'function-call',
          'image-recognition',
          'structured-output',
          'file-search'
        ]),
        pricing: {
          input: { currency: 'USD', perMillionTokens: input },
          cacheRead: { currency: 'USD', perMillionTokens: cacheRead },
          cacheWrite: { currency: 'USD', perMillionTokens: cacheWrite },
          output: { currency: 'USD', perMillionTokens: output }
        },
        reasoning: { controls: [{ kind: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }] }
      })
      expect(isServerToolModelEligible(id, 'openai', 'web-search')).toBe(true)
    }
  )

  it.each([
    ['gpt-6-1-terra', 2, 0.1, 2.5, 7.5],
    ['gpt-6-1-sol', 4, 0.2, 5, 15],
    ['gpt-6-sol', 4, 0.4, 5, 15],
    ['gpt-6-luna', 0.2, 0.02, 0.25, 0.75]
  ] as const)('prices %s long-context requests above 272K input tokens', (id, input, cacheRead, cacheWrite, output) => {
    expect(loader.findModel(id)?.pricing?.inputTokenTiers).toEqual([
      {
        minInputTokens: 272001,
        input: { currency: 'USD', perMillionTokens: input },
        cacheRead: { currency: 'USD', perMillionTokens: cacheRead },
        cacheWrite: { currency: 'USD', perMillionTokens: cacheWrite },
        output: { currency: 'USD', perMillionTokens: output }
      }
    ])
  })

  it('catalogs GPT-6 Astra with its documented capabilities, limits, and reasoning controls', () => {
    expect(loader.findModel('gpt-6-astra')).toMatchObject({
      id: 'gpt-6-astra',
      name: 'GPT-6 Astra',
      ownedBy: 'openai',
      capabilities: expect.arrayContaining([
        'reasoning',
        'function-call',
        'image-recognition',
        'structured-output',
        'file-search'
      ]),
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      contextWindow: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      pricing: {
        input: { currency: 'USD', perMillionTokens: 10 },
        cacheRead: { currency: 'USD', perMillionTokens: 1 },
        cacheWrite: { currency: 'USD', perMillionTokens: 12.5 },
        output: { currency: 'USD', perMillionTokens: 50 },
        inputTokenTiers: [
          {
            minInputTokens: 272001,
            input: { currency: 'USD', perMillionTokens: 20 },
            cacheRead: { currency: 'USD', perMillionTokens: 2 },
            cacheWrite: { currency: 'USD', perMillionTokens: 25 },
            output: { currency: 'USD', perMillionTokens: 75 }
          }
        ]
      },
      parameterSupport: {
        frequencyPenalty: false,
        maxTokens: true,
        presencePenalty: false,
        stopSequences: false,
        systemMessage: true,
        temperature: { supported: false },
        topK: { supported: false },
        topP: { supported: false }
      },
      reasoning: {
        controls: [{ kind: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }]
      }
    })
  })

  it('keeps GPT-6 Astra on the OpenAI Responses endpoint', () => {
    expect(loader.findProvider('openai')).toMatchObject({
      defaultChatEndpoint: 'openai-responses',
      endpointConfigs: {
        'openai-responses': { adapterFamily: 'openai' }
      }
    })
    expect(loader.findOverride('openai', 'gpt-6-astra')).toBeNull()
  })

  // The base catalog infers the platform-API ladder for gpt-5.6 (`none`…`xhigh`), which the Codex
  // backend neither accepts (`none`) nor is limited to (`max`/`ultra`); each SKU carries its own.

  it('enables OpenAI web search for GPT-6 Astra', () => {
    expect(isServerToolModelEligible('gpt-6-astra', 'openai', 'web-search')).toBe(true)
  })
})
