import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { json } from 'node:stream/consumers'

import { createOpenAI } from '@ai-sdk/openai'
import { expect, it } from 'vitest'

import { makeModel, makeProvider } from '@main/ai/__tests__/fixtures'
import { applyOpenAIProModeToProviderOptions } from '@main/ai/utils/options'
import { createUniqueModelId, ENDPOINT_TYPE } from '@shared/data/types/model'

import { createPersistentResponsesFetch } from '../persistentResponsesFetch'

it.each(['openai', 'openrouter'] as const)('sends %s Astra Pro over Responses without mode or effort', async (id) => {
  const endpoint = ENDPOINT_TYPE.OPENAI_RESPONSES
  const provider = makeProvider({ id, endpointConfigs: { [endpoint]: { adapterFamily: 'openai' } } })
  const apiModelId = id === 'openai' ? 'gpt-6.3-astra' : 'openai/gpt-6.3-astra'
  const model = makeModel({ id: createUniqueModelId(id, apiModelId), providerId: id, apiModelId })
  const options = applyOpenAIProModeToProviderOptions(
    { openai: { reasoningEffort: 'high', reasoningMode: 'pro', reasoningSummary: 'detailed' } },
    'openai',
    provider,
    model,
    endpoint,
    model.id
  )
  const receiver = createServer()
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  try {
    const baseURL = 'http://127.0.0.1:' + (receiver.address() as AddressInfo).port + '/v1'
    const signal = AbortSignal.timeout(4000)
    const client = createOpenAI({
      apiKey: '',
      baseURL,
      fetch: createPersistentResponsesFetch(fetch, {
        signal,
        route: baseURL,
        save: () => {
          throw new Error('Unexpected response')
        }
      })
    })
    const received = once(receiver, 'request', { signal })
    const sending = client.responses(apiModelId).doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Compute 2 + 2.' }] }],
      providerOptions: options,
      abortSignal: signal
    })
    const [request] = await Promise.race([
      received,
      sending.then(() => {
        throw new Error('Unexpected response')
      })
    ])
    const body = await json(request)
    request.socket.destroy()
    await expect(sending).rejects.toThrow()
    expect(request.url).toBe('/v1/responses')
    expect(body).toMatchObject({
      model: apiModelId,
      store: false,
      stream: true,
      tools: [{ type: 'clock' }],
      include: expect.arrayContaining(['reasoning.encrypted_content'])
    })
    expect(body).toHaveProperty('reasoning', { experimental: { persistent: { deadline: '24h' } }, summary: 'detailed' })
  } finally {
    receiver.closeAllConnections()
    receiver.close()
  }
})
