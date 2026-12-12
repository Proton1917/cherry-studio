import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { ENDPOINT_TYPE } from '@shared/data/types/model'
import { getProModeEffort, resolveProMode } from '@shared/utils/proMode'

import { makeModel, makeProvider } from '../../__tests__/fixtures'
import { ALL_MEDIA } from '../../messages/messageCapabilities'
import { toModelMessages } from '../../messages/messageRules'
import { createProModeStream, resolveCollaborativeProMode } from '../index'
import { createNativeProCoordinator } from '../nativeBinding'

const endpoint = ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
const provider = makeProvider({ id: 'deepseek', endpointConfigs: { [endpoint]: { adapterFamily: 'deepseek' } } })
const model = makeModel({ id: 'deepseek::deepseek-v4-pro', providerId: provider.id })

describe('Pro execution', () => {
  it('runs collaborative exploration only for the selected desktop model', () => {
    const selected = { proModeModelId: model.id }
    expect(resolveCollaborativeProMode(selected, provider, model, endpoint)?.adapter).toBe('deepseek')
    expect(
      resolveCollaborativeProMode({ proModeModelId: 'openai::gpt-6.3-astra' }, provider, model, endpoint)
    ).toBeUndefined()
    expect(
      resolveCollaborativeProMode({ ...selected, contextOwner: 'caller' }, provider, model, endpoint)
    ).toBeUndefined()
  })

  it.each(['openai', 'openrouter'] as const)(
    'uses persistent reasoning instead of a fixed effort or a second Pro run on %s',
    (id) => {
      const responses = ENDPOINT_TYPE.OPENAI_RESPONSES
      const service = makeProvider({
        id,
        defaultChatEndpoint: id === 'openai' ? responses : endpoint,
        endpointConfigs: { [responses]: { adapterFamily: 'openai' }, [endpoint]: { adapterFamily: 'openrouter' } }
      })
      const astra = makeModel({
        id: id === 'openai' ? 'openai::gpt-6.3-astra' : 'openrouter::openai/gpt-6.3-astra',
        providerId: id,
        proModeHarness: true
      })
      const pro = resolveProMode(service, astra)
      expect(pro).toEqual({ kind: 'request', transport: 'persistent' })
      expect(getProModeEffort(pro!, astra)).toBeUndefined()
      expect(resolveCollaborativeProMode({ proModeModelId: astra.id }, service, astra, responses)).toBeUndefined()
    }
  )

  it('releases turn resources even if the user stopped before stream setup', async () => {
    const resources = new AbortController()
    const stream = createProModeStream({
      provider,
      model,
      endpointType: endpoint,
      initialMessages: [],
      sdkConfig: {
        providerId: 'deepseek',
        providerOptionsKey: 'deepseek',
        modelId: 'deepseek-v4-pro',
        providerSettings: {}
      },
      options: {},
      plugins: [],
      hookParts: [],
      mediaCapabilities: ALL_MEDIA,
      toolResultMediaCapabilities: ALL_MEDIA,
      signal: AbortSignal.abort(),
      disposeTurnResources: async () => resources.abort()
    })
    expect((await stream.getReader().read()).done).toBe(true)
    expect(resources.signal.aborted).toBe(true)
  })

  it('shares an in-flight read across routes and reuses the actual file contents', async () => {
    const coordinator = createNativeProCoordinator({
      userQuestion: 'Which Rust crate implements Pro?',
      initialRoutes: 2
    })
    coordinator.pollNextActions(0)
    const file = 'native/pro-mode/Cargo.toml'
    const args = JSON.stringify({ path: file })
    const first = coordinator.resolveToolCall('A', 0, 'read_file', args)
    expect(first.kind).toBe('execute')
    expect(coordinator.resolveToolCall('B', 0, 'read_file', args)).toMatchObject({
      kind: 'inflight',
      dedupKey: first.dedupKey
    })
    const text = await readFile(file, 'utf8')
    coordinator.completeExternalTool('A', first.dedupKey!, 'read_file', file, text, false, 1)
    const shared = coordinator.resolveToolCall('B', 0, 'read_file', args)
    expect(shared.kind).toBe('cached')
    expect(shared.output).toContain(text)
    coordinator.cancel()
    expect(coordinator.pollNextActions(60000)).toEqual([])
  })

  it('invalidates dependent claims after a verifier supplies a counterexample', () => {
    const coordinator = createNativeProCoordinator({
      userQuestion: 'Every prime is odd. Is that true?',
      locale: 'en',
      policy: 'adaptive',
      initialRoutes: 4,
      maxRoutes: 5
    })
    coordinator.pollNextActions(0)
    const claim = coordinator.proposeClaim('A', 0, 'Every prime is odd.', undefined, true, undefined, undefined, 100)
    const verifier = claim.actions.find((a) => a.kind === 'spawn_route')?.routeId
    expect(verifier).toBe('E')
    coordinator.proposeClaim('B', 0, 'The sum of any two primes is even.', ['C1'], false, undefined, undefined, 200)
    const result = coordinator.refuteClaim(verifier!, 0, 'C1', '2 is prime and even.', undefined, 300)
    expect(result.output).toContain('C2')
    const graph = coordinator.resolveToolCall('A', 0, 'query_graph', '{}').output
    expect(graph).toMatch(/refuted/i)
    expect(graph).toMatch(/stale/i)
  })

  it('keeps a displayed summary out of subsequent model input while retaining the answer', async () => {
    const replay = await toModelMessages([
      {
        id: 'prime',
        role: 'assistant',
        parts: [
          {
            type: 'reasoning',
            text: 'Inspect even primes.',
            providerMetadata: { cherry: { reasoningKind: 'summary' } }
          },
          { type: 'text', text: '2 is prime and even.' }
        ]
      }
    ])
    expect(JSON.stringify(replay)).toContain('2 is prime and even.')
    expect(JSON.stringify(replay)).not.toContain('Inspect even primes.')
  })
})
