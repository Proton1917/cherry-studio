import { createOpenAI } from '@ai-sdk/openai'
import type { ProviderOptions } from '@ai-sdk/provider-utils'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { describe, expect, it } from 'vitest'

import { createUniqueModelId, ENDPOINT_TYPE, MODEL_CAPABILITY } from '@shared/data/types/model'
import { canConfigureProModeHarness, resolveProMode } from '@shared/utils/proMode'

import { makeModel, makeProvider } from '../../__tests__/fixtures'
import { applyOpenAIProModeToProviderOptions } from '../options'

describe('OpenAI Pro request serialization', () => {
  it('switches between a native Chat Completions model and its Responses-only Pro counterpart', () => {
    const provider = makeProvider({
      id: 'openai',
      defaultChatEndpoint: ENDPOINT_TYPE.OPENAI_RESPONSES,
      endpointConfigs: {
        [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: { adapterFamily: 'openai-compatible' },
        [ENDPOINT_TYPE.OPENAI_RESPONSES]: { adapterFamily: 'openai' }
      }
    })
    const ordinary = makeModel({
      id: 'openai::gpt-5.4',
      endpointTypes: [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]
    })
    const pro = makeModel({ id: 'openai::gpt-5.4-pro' })

    expect(resolveProMode(provider, ordinary)).toEqual({
      kind: 'model',
      enabled: false,
      alternateModelId: 'gpt-5.4-pro'
    })
    expect(resolveProMode(provider, pro)).toEqual({
      kind: 'model',
      enabled: true,
      alternateModelId: 'gpt-5.4'
    })
  })

  it('applies only a declared high effort to an independent Pro model', () => {
    const endpointType = ENDPOINT_TYPE.OPENAI_RESPONSES
    const provider = makeProvider({
      id: 'openai',
      endpointConfigs: { [endpointType]: { adapterFamily: 'openai' } }
    })
    const model = makeModel({ id: 'openai::gpt-5.4-pro', reasoning: { selectableEfforts: ['high', 'xhigh'] } })
    const baseOptions = { openai: { reasoningEffort: 'xhigh' } }

    expect(applyOpenAIProModeToProviderOptions(baseOptions, 'openai', provider, model, endpointType, model.id)).toEqual(
      { openai: { forceReasoning: true, reasoningEffort: 'high' } }
    )
    expect(
      applyOpenAIProModeToProviderOptions(
        baseOptions,
        'openai',
        provider,
        { ...model, reasoning: undefined },
        endpointType,
        model.id
      )
    ).toEqual(baseOptions)
  })

  it.each([
    ['openai', ENDPOINT_TYPE.OPENAI_RESPONSES],
    ['openrouter', ENDPOINT_TYPE.OPENAI_RESPONSES],
    ['openrouter', ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]
  ] as const)('serializes %s %s with fixed high effort and the selected model ID', async (providerId, endpointType) => {
    const responses = endpointType === ENDPOINT_TYPE.OPENAI_RESPONSES
    const apiModelId = providerId === 'openai' ? 'gpt-6.2-sol' : 'openai/gpt-6.2-sol'
    const id = createUniqueModelId(providerId, apiModelId)
    const namespace = responses ? 'openai' : 'openrouter'
    const provider = makeProvider({
      id: providerId,
      endpointConfigs: { [endpointType]: { adapterFamily: namespace } }
    })
    const model = makeModel({ id, providerId, apiModelId })
    const baseOptions = {
      [namespace]: responses ? { reasoningEffort: 'low', forceReasoning: true } : { reasoning: { effort: 'low' } }
    }
    let request: { pathname: string; body: unknown } | undefined
    const fetch: typeof globalThis.fetch = async (input, init) => {
      request = {
        pathname: new URL(input instanceof Request ? input.url : input).pathname,
        body: JSON.parse(String(init?.body))
      }
      throw new Error('Captured outbound request')
    }
    const settings = { apiKey: 'local-capture', baseURL: 'https://example.test/v1', fetch }
    const sdkModel = responses
      ? createOpenAI(settings).responses(apiModelId)
      : createOpenRouter(settings).chat(apiModelId)
    const send = (providerOptions: ProviderOptions) =>
      sdkModel.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Test request' }] }],
        providerOptions
      })

    await expect(
      send(applyOpenAIProModeToProviderOptions(baseOptions, namespace, provider, model, endpointType, id))
    ).rejects.toThrow('Captured outbound request')
    expect(request).toMatchObject({
      pathname: responses ? '/v1/responses' : '/v1/chat/completions',
      body: { model: apiModelId, reasoning: { mode: 'pro', effort: 'high' } }
    })

    await expect(
      send(
        applyOpenAIProModeToProviderOptions(
          baseOptions,
          namespace,
          provider,
          model,
          endpointType,
          createUniqueModelId(providerId, 'gpt-6.2-astra')
        )
      )
    ).rejects.toThrow('Captured outbound request')
    expect(request?.body).toHaveProperty('reasoning', { effort: 'low' })
  })

  it('recognizes deepseek-v4-pro variants for collaborative Pro without injecting OpenAI wire fields', () => {
    const deepseekProvider = makeProvider({
      id: 'deepseek',
      endpointConfigs: { [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: { adapterFamily: 'deepseek' } }
    })
    const v4Pro = makeModel({
      id: 'deepseek::deepseek-v4-pro',
      providerId: 'deepseek',
      apiModelId: 'deepseek-v4-pro',
      reasoning: { selectableEfforts: ['none', 'low', 'high', 'max'] }
    })
    const openRouterProvider = makeProvider({
      id: 'openrouter',
      endpointConfigs: { [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: { adapterFamily: 'openrouter' } }
    })
    const datedV4Pro = makeModel({
      id: 'openrouter::deepseek/deepseek-v4-pro-0813',
      providerId: 'openrouter',
      apiModelId: 'deepseek/deepseek-v4-pro-0813',
      reasoning: { selectableEfforts: ['none', 'high'] }
    })
    const v4Flash = makeModel({
      id: 'deepseek::deepseek-v4-flash',
      providerId: 'deepseek',
      apiModelId: 'deepseek-v4-flash'
    })

    expect(resolveProMode(deepseekProvider, v4Pro)).toEqual({
      kind: 'collaborative',
      adapter: 'deepseek',
      effort: 'max'
    })
    expect(resolveProMode(openRouterProvider, datedV4Pro)).toEqual({
      kind: 'collaborative',
      adapter: 'deepseek',
      effort: 'high'
    })
    expect(resolveProMode(deepseekProvider, v4Flash)).toBeUndefined()

    const baseOptions = { deepseek: { thinking: { type: 'enabled' }, reasoningEffort: 'max' } }
    expect(
      applyOpenAIProModeToProviderOptions(
        baseOptions,
        'deepseek',
        deepseekProvider,
        v4Pro,
        ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS,
        v4Pro.id
      )
    ).toEqual(baseOptions)
  })

  it.each([
    ['together', 'deepseek-ai/DeepSeek-V4.1-Flash-1017'],
    ['openrouter', 'deepseek/deepseek-v4.1-flash-1017'],
    ['openrouter', 'deepseek/deepseek-v4.1-flash-20261017'],
    ['deepseek', 'deepseek-flash']
  ])('enables collaborative Pro for Flash 1017 via %s (%s)', (providerId, apiModelId) => {
    const provider = makeProvider({ id: providerId })
    const model = makeModel({ id: createUniqueModelId(providerId, apiModelId), providerId, apiModelId })
    expect(resolveProMode(provider, model)).toMatchObject({ kind: 'collaborative', adapter: 'deepseek' })
  })

  it('keeps the earlier Together V4.1 Flash model outside collaborative Pro', () => {
    const provider = makeProvider({ id: 'together' })
    const model = makeModel({ id: 'together::deepseek-ai/DeepSeek-V4.1-Flash' })
    expect(resolveProMode(provider, model)).toBeUndefined()
  })

  it('uses native request Pro before a saved harness override and keeps a separate Pro model native', () => {
    const endpointType = ENDPOINT_TYPE.OPENAI_RESPONSES
    const provider = makeProvider({ id: 'openai', endpointConfigs: { [endpointType]: { adapterFamily: 'openai' } } })
    const current = makeModel({ id: 'openai::gpt-6.2-sol', proModeHarness: true })
    const independent = makeModel({ id: 'openai::gpt-5.4-pro', proModeHarness: true })
    const paired = makeModel({ id: 'openai::gpt-5.4', proModeHarness: true })
    expect(resolveProMode(provider, current, endpointType)).toMatchObject({ kind: 'request' })
    expect(resolveProMode(provider, independent, endpointType)).toMatchObject({ kind: 'model', enabled: true })
    expect(resolveProMode(provider, paired, endpointType)).toMatchObject({ kind: 'collaborative', adapter: 'generic' })
    expect(canConfigureProModeHarness(provider, current, endpointType)).toBe(false)
    expect(canConfigureProModeHarness(provider, paired, endpointType)).toBe(true)
  })

  it('honors manual settings for streaming chat and excludes non-chat models', () => {
    const provider = makeProvider({ id: 'local' })
    const chat = makeModel({ id: 'local::chat', providerId: 'local', capabilities: [], proModeHarness: true })
    const embedding = makeModel({ ...chat, capabilities: [MODEL_CAPABILITY.EMBEDDING] })
    expect(resolveProMode(provider, chat)).toMatchObject({ kind: 'collaborative', adapter: 'generic' })
    expect(resolveProMode(provider, embedding)).toBeUndefined()

    const deepseek = makeModel({ id: 'deepseek::deepseek-v4-pro', providerId: 'deepseek', proModeHarness: false })
    expect(resolveProMode(makeProvider({ id: 'deepseek' }), deepseek)).toBeUndefined()
  })
})
