import { describe, expect, it } from 'vitest'

import { createAiUsageCaptureContext, resolveUsageFreeQuota } from '../usageCapture'

describe('resolveUsageFreeQuota & createAiUsageCaptureContext', () => {
  it('captures third-party free-variant models as free unless custom pricing overrides it, and omits flag for paid models', () => {
    expect(resolveUsageFreeQuota({ providerId: 'openrouter', modelId: 'deepseek/deepseek-r1:free' })).toBe(true)
    expect(
      resolveUsageFreeQuota({
        providerId: 'openrouter',
        modelId: 'deepseek/deepseek-r1:free',
        hasCustomPricing: true
      })
    ).toBe(false)

    const regularContext = createAiUsageCaptureContext({
      providerId: 'openai',
      modelId: 'gpt-4o',
      pricing: {
        input: { perMillionTokens: 2.5, currency: 'USD' },
        output: { perMillionTokens: 10, currency: 'USD' }
      },
      isFreeQuota: resolveUsageFreeQuota({ providerId: 'openai', modelId: 'gpt-4o' })
    })

    expect(regularContext.pricingSnapshot?.isFreeQuota).toBeUndefined()
    expect('isFreeQuota' in (regularContext.pricingSnapshot ?? {})).toBe(false)
  })
})
