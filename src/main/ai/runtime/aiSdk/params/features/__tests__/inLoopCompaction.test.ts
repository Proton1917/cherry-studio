import { readFileSync } from 'node:fs'

import { createOpenAI } from '@ai-sdk/openai'
import { setupTestDatabase } from '@test-helpers/db'
import { type ModelMessage, jsonSchema } from 'ai'
import { describe, expect, it } from 'vitest'

import { makeModel, makeProvider } from '@main/ai/__tests__/fixtures'
import { temporaryChatService } from '@main/data/services/TemporaryChatService'
import type { CompactionSink } from '@shared/ai/compaction'
import { DEFAULT_CONTEXT_SETTINGS } from '@shared/data/types/contextSettings'
import { ENDPOINT_TYPE } from '@shared/data/types/model'

import { collectFromFeatures } from '../../collectFromFeatures'
import type { RequestScope } from '../../scope'
import { computeKeepRecentTurns, inLoopCompactionFeature } from '../inLoopCompaction'

const endpoint = ENDPOINT_TYPE.OPENAI_RESPONSES
const model = makeModel({ id: 'openai::gpt-6.3-astra', contextWindow: 8192 })
const provider = makeProvider({
  id: 'openai',
  defaultChatEndpoint: endpoint,
  endpointConfigs: { [endpoint]: { adapterFamily: 'openai' } }
})
// 本地禁用端口使真实 SDK 在压缩失败场景下也只访问本机。
const languageModel = createOpenAI({ baseURL: 'http://127.0.0.1:1/v1', apiKey: '' }).responses('gpt-6.3-astra')
const request = { conversation: { id: 'chat', topicId: 'chat' } }
const settings = DEFAULT_CONTEXT_SETTINGS
const document = readFileSync('README.md', 'utf8')
const longText = document.repeat(9)
const latest: ModelMessage = { role: 'user', content: 'What is the build command?' }

function scope(overrides: Partial<RequestScope> = {}): RequestScope {
  return {
    model,
    provider,
    endpointType: endpoint,
    request,
    contextSettings: settings,
    compressionModel: { languageModel, contextWindow: 8192 },
    ...overrides
  } as RequestScope
}

function prepare(overrides: Partial<RequestScope> = {}) {
  const statuses: string[] = []
  const sink: CompactionSink = (_, event) => statuses.push(event.status)
  const hooks = inLoopCompactionFeature.contributeHooks!(scope({ compactionSink: sink, ...overrides }))
  return {
    statuses,
    step: async (messages: ModelMessage[]) =>
      hooks.prepareStep!({ messages, steps: [], stepNumber: 0, model: languageModel, experimental_context: undefined })
  }
}

describe('in-loop compaction eligibility', () => {
  it('excludes both summarization and overflow retry for persistent Pro while preserving ordinary Astra', () => {
    const ordinary = collectFromFeatures(scope(), [inLoopCompactionFeature])
    expect(ordinary.hookParts[0].prepareStep).toBeTypeOf('function')
    expect(ordinary.modelAdapters.map((adapter) => adapter.name)).toContain('context-overflow-recovery')
    const selected = scope({ request: { ...request, proModeModelId: model.id } })
    const pro = collectFromFeatures(selected, [inLoopCompactionFeature])
    expect(pro.hookParts).toHaveLength(0)
    expect(pro.modelAdapters).toHaveLength(0)
  })
  it.each([
    ['no topic', { request: { conversation: { id: 'translation' } } }],
    ['gateway', { request: { ...request, contextOwner: 'caller' } }],
    ['disabled context', { contextSettings: { ...settings, enabled: false } }],
    ['disabled compression', { contextSettings: { ...settings, compress: { ...settings.compress, enabled: false } } }],
    ['missing compressor', { compressionModel: null }]
  ] satisfies [string, Partial<RequestScope>][])('skips %s', (_, input) => {
    expect(inLoopCompactionFeature.applies!(scope(input))).toBe(false)
  })
  it('omits window-based hooks when the model has no window', () => {
    const hooks = inLoopCompactionFeature.contributeHooks!(scope({ model: makeModel() }))
    expect(hooks.prepareStep).toBeUndefined()
  })
})

describe('temporary chat', () => {
  setupTestDatabase()
  it('uses actual temporary topic ownership', () => {
    const { id } = temporaryChatService.createTopic({ name: 'Temporary session' })
    try {
      expect(inLoopCompactionFeature.applies!(scope({ request: { conversation: { id, topicId: id } } }))).toBe(false)
    } finally {
      temporaryChatService.deleteTopic(id)
    }
  })
})

describe('in-loop compaction with the native tokenizer', () => {
  it('prices audio as media and leaves an oversized single turn intact', async () => {
    const run = prepare()
    const audio = {
      type: 'file',
      mediaType: 'audio/wav',
      data: readFileSync('scripts/e2e/regression/fixtures/media/sample.wav').toString('base64')
    } as const
    await run.step([{ role: 'user', content: [audio] }])
    expect(run.statuses).toEqual([])
    expect(await run.step([{ role: 'user', content: [audio, { type: 'text', text: longText }] }])).toBeUndefined()
    expect(run.statuses).toEqual(['compacting', 'skipped'])
  })

  it('includes the system prompt and only active tool schemas in the budget', async () => {
    const tools = { lookup: { description: longText, inputSchema: jsonSchema({ type: 'object' }) } }
    const inactive = prepare({ tools, request: { ...request, callOverrides: { activeTools: [] } } })
    await inactive.step([latest])
    expect(inactive.statuses).toEqual([])
    for (const input of [{ system: longText }, { tools }]) {
      const run = prepare(input)
      await run.step([latest])
      expect(run.statuses).toEqual(['compacting', 'skipped'])
    }
  })

  it('uses the configured threshold and reserves space for the requested output', async () => {
    const messages: ModelMessage[] = [{ role: 'user', content: document }]
    const normal = prepare()
    await normal.step(messages)
    expect(normal.statuses).toEqual([])
    const lowered = prepare({
      contextSettings: { ...settings, compress: { ...settings.compress, thresholdPercent: 20 } }
    })
    await lowered.step(messages)
    expect(lowered.statuses).toEqual(['compacting', 'skipped'])
    const reserved = prepare({ request: { ...request, callOverrides: { maxOutputTokens: 6500 } } })
    await reserved.step(messages)
    expect(reserved.statuses).toEqual(['compacting', 'skipped'])
  })

  it('preserves history and stops attempting compaction after a real SDK failure', async () => {
    const run = prepare()
    const messages: ModelMessage[] = [
      { role: 'user', content: longText },
      { role: 'assistant', content: document },
      latest
    ]
    expect(await run.step(messages)).toBeUndefined()
    expect(await run.step([...messages, { role: 'assistant', content: document }])).toBeUndefined()
    expect(run.statuses).toEqual(['compacting', 'skipped'])
    expect(messages[0].content).toBe(longText)
  })

  it('propagates cancellation when summarization starts and closes its progress anchor', async () => {
    const controller = new AbortController()
    const events: string[] = []
    const run = prepare({
      signal: controller.signal,
      compactionSink: (_, event) => {
        events.push(event.status)
        if (event.status === 'compacting') controller.abort()
      }
    })
    await expect(
      run.step([{ role: 'user', content: longText }, { role: 'assistant', content: document }, latest])
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(events).toEqual(['compacting', 'skipped'])
  })
})

describe('turn retention', () => {
  it('keeps parallel tool outputs attached to the assistant and excludes system instructions', () => {
    const paths = ['README.md', 'package.json']
    const turns: ModelMessage[] = [
      { role: 'system', content: 'Use local files.' },
      latest,
      {
        role: 'assistant',
        content: paths.map((path) => ({ type: 'tool-call', toolName: 'read_file', toolCallId: path, input: { path } }))
      },
      ...paths.map(
        (path): ModelMessage => ({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolName: 'read_file',
              toolCallId: path,
              output: { type: 'text', value: readFileSync(path, 'utf8') }
            }
          ]
        })
      ),
      { role: 'user', content: 'Which package manager?' }
    ]
    expect(computeKeepRecentTurns(turns, 1_000_000, 'openai')).toBe(3)
    expect(computeKeepRecentTurns(turns, 100, 'openai')).toBe(2)
    expect(computeKeepRecentTurns(turns, 1, 'openai')).toBe(1)
  })
  it('keeps the one-turn floor for empty history', () => {
    expect(computeKeepRecentTurns([], 0, 'openai')).toBe(1)
  })
})
