import { describe, expect, it } from 'vitest'

import {
  continuePersistentResponsesRequest,
  createPersistentResponsesRequest,
  readPersistentDeadline
} from '../openAIPersistentReasoning'

const user = { type: 'message', role: 'user', content: 'Prove the lemma' }
const tool = { type: 'function', name: 'check_proof', parameters: { type: 'object' } }
const deadline = {
  type: 'reasoning_deadline',
  id: 'rd_1',
  deadline: '2026-12-13T00:00:00Z',
  reason: 'activated'
}
const output = [
  deadline,
  { type: 'current_time_reminder', id: 'ctr_1', current_time: '2026-12-12T00:00:00Z' },
  { type: 'clock_call', id: 'cc_1', call_id: 'clock_1' },
  { type: 'clock_call_output', id: 'cco_1', call_id: 'clock_1', output: '2026-12-12T01:00:00Z' },
  { type: 'reasoning', id: 'rs_1', encrypted_content: 'ciphertext', summary: [] },
  { type: 'message', role: 'assistant', phase: 'commentary', content: [] },
  { type: 'function_call', call_id: 'call_1', name: 'check_proof', arguments: '{}' }
]
const result = { type: 'function_call_output', call_id: 'call_1', output: 'valid' }

describe('OpenAI Persistent Responses protocol', () => {
  it('creates a stateless native request without a fixed effort or Pro mode', () => {
    expect(
      createPersistentResponsesRequest({
        input: [user],
        tools: [tool],
        include: ['web_search_call.action.sources'],
        summary: 'detailed'
      })
    ).toEqual({
      model: 'gpt-6.3-astra',
      store: false,
      input: [user],
      tools: [tool, { type: 'clock' }],
      include: ['web_search_call.action.sources', 'reasoning.encrypted_content'],
      reasoning: {
        experimental: { persistent: { deadline: '24h' } },
        summary: 'detailed'
      }
    })
  })

  it('preserves an existing clock and encrypted reasoning inclusion', () => {
    const request = createPersistentResponsesRequest({
      input: [user],
      tools: [{ type: 'clock' }],
      include: ['reasoning.encrypted_content']
    })
    expect(request.tools).toEqual([{ type: 'clock' }])
    expect(request.include).toEqual(['reasoning.encrypted_content'])
  })

  it('replays every output item and appends the local tool result without renewing the deadline', () => {
    const request = createPersistentResponsesRequest({ input: [user], tools: [tool] })
    const continued = continuePersistentResponsesRequest(request, output, [result])

    expect(continued.input).toEqual([user, ...output, result])
    expect(continued.reasoning).toEqual(request.reasoning)
    expect(continued.tools).toEqual(request.tools)
    expect(request.input).toEqual([user])
  })

  it('appends an explicit deadline renewal after the tool result', () => {
    const request = createPersistentResponsesRequest({ input: [user], tools: [tool] })
    const continued = continuePersistentResponsesRequest(request, output, [result], true)

    expect(continued.input).toEqual([
      user,
      ...output,
      result,
      {
        type: 'configuration_update',
        reasoning: { experimental: { persistent: { deadline: '24h' } } }
      }
    ])
  })

  it('keeps the server deadline when a continuation contains no deadline item', () => {
    expect(readPersistentDeadline(output)).toBe(deadline.deadline)
    expect(readPersistentDeadline([], deadline.deadline)).toBe(deadline.deadline)
    expect(readPersistentDeadline([])).toBeUndefined()
  })

  it('adopts the latest authoritative deadline after renewal', () => {
    const updated = {
      ...deadline,
      reason: 'updated',
      deadline: '2026-12-14T00:00:00Z'
    }
    expect(readPersistentDeadline([deadline, updated], deadline.deadline)).toBe(updated.deadline)
  })
})
