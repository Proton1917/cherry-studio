import { afterEach, expect, expectTypeOf, it, vi } from 'vitest'

import { cloneObservationValue } from '@cherrystudio/agent-runtime'
import type { ProjectedExecution } from '@shared/ai/messageProjection'
import type { CherryUIMessage } from '@shared/data/types/message'

import type { PersistenceBackend } from '../persistence/PersistenceBackend'
import { TopicMessageProjection } from '../TopicMessageProjection'

const message = (text: string): CherryUIMessage => ({
  id: 'native',
  role: 'assistant',
  parts: [{ type: 'text', text, state: 'streaming' }]
})
afterEach(() => vi.useRealTimers())

it('retains accepted thinking counts while publication is pending', () => {
  const projection = new TopicMessageProjection('topic', cloneObservationValue)
  projection.begin([{ executionId: 'p::a', attemptId: 1, anchorMessageId: 'a' }], true)
  const count = { count: 10, estimated: true }
  projection.accumulate('p::a', 1, { ...message('accepted'), metadata: { thinkingTokens: count } })
  count.count = 90
  expect(projection.snapshot().messages[0].metadata?.thinkingTokens?.count).toBe(10)
  projection.dispose()
})

it('requires a committed row identity from each durable write and forbids it on live or unresolved executions', () => {
  expectTypeOf<() => void>().not.toExtend<PersistenceBackend<'sqlite'>['persistAssistant']>()
  expectTypeOf<() => { messageId: string }>().not.toExtend<PersistenceBackend<'agents-db'>['persistAssistant']>()
  expectTypeOf<() => { messageId: string }>().not.toExtend<PersistenceBackend<'temp'>['persistAssistant']>()
  expectTypeOf<{
    executionId: 'p::m'
    attemptId: number
    status: 'active' | 'unresolved'
    savedMessageId: string
  }>().not.toExtend<ProjectedExecution>()
})

// A retry may reuse both model and message IDs; late frames/terminals must still be rejected.
it('fences attempt replacement and preserves independently running siblings', () => {
  vi.useFakeTimers()
  const projection = new TopicMessageProjection('topic', (value) => value)
  projection.begin(
    [
      { executionId: 'p::a', attemptId: 1, anchorMessageId: 'a' },
      { executionId: 'p::b', attemptId: 2, anchorMessageId: 'b' }
    ],
    true
  )
  projection.accumulate('p::a', 1, message('old'))
  projection.accumulate('p::b', 2, message('sibling'))
  projection.begin([{ executionId: 'p::a', attemptId: 3, anchorMessageId: 'a' }], false)
  projection.accumulate('p::a', 3, message('new'))
  projection.onDone({ status: 'success', modelId: 'p::a', attemptId: 1, finalMessage: message('stale') })
  projection.accumulate('p::a', 1, message('stale chunk'))
  const view = projection.snapshot()
  expect(view.messages.map((item) => [item.id, item.parts[0]])).toEqual([
    ['b', expect.objectContaining({ text: 'sibling' })],
    ['a', expect.objectContaining({ text: 'new' })]
  ])
  expect(view.executions.map((execution) => [execution.attemptId, execution.status])).toEqual([
    [3, 'active'],
    [2, 'active']
  ])
  projection.dispose()
})

// Terminal publication must contain all accepted text even when its coalescing timer has not fired.
it.each(['success', 'paused', 'error'] as const)('flushes the final message with %s state', (status) => {
  vi.useFakeTimers()
  const projection = new TopicMessageProjection('topic', (value) => value)
  projection.begin([{ executionId: 'p::a', attemptId: 1, anchorMessageId: 'a' }], true)
  projection.accumulate('p::a', 1, message('complete text'))
  const result = {
    modelId: 'p::a' as const,
    attemptId: 1,
    userMessageId: 'queued-user',
    finalMessage: message('complete text')
  }
  if (status === 'success') projection.onDone({ ...result, status })
  else if (status === 'paused') projection.onPaused({ ...result, status })
  else projection.onError({ ...result, status, error: { name: 'Error', message: 'provider failed', stack: '' } })
  const view = projection.snapshot()
  expect(view.messages[0].parts[0]).toMatchObject({ text: 'complete text' })
  expect(view.executions[0].status).toBe(status === 'success' ? 'done' : status)
  expect(view.executions[0]).toMatchObject({ userMessageId: 'queued-user' })
  if (status === 'error') expect(view.messages[0].parts.at(-1)).toMatchObject({ type: 'data-error' })
  projection.dispose()
})

// Acceptance must detach mutable native messages before coalescing; later mutation is not an accepted frame.
it('publishes only accepted snapshots and leaves earlier batches immutable', () => {
  vi.useFakeTimers()
  const projection = new TopicMessageProjection('topic', (value) => cloneObservationValue(value))
  projection.begin([{ executionId: 'p::a', attemptId: 1, anchorMessageId: 'a' }], true)
  const source = message('accepted')
  projection.accumulate('p::a', 1, source)
  source.parts.splice(0, 1, { type: 'text', text: 'unaccepted mutation' })
  const baseline = projection.snapshot()
  expect(baseline.messages[0]).toMatchObject({ id: 'a', parts: [{ text: 'accepted' }] })
  projection.accumulate('p::a', 1, source)
  expect(projection.snapshot().messages[0]).toMatchObject({ parts: [{ text: 'unaccepted mutation' }] })
  expect(baseline.messages[0]).toMatchObject({ parts: [{ text: 'accepted' }] })
  projection.dispose()
})
