import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { readUIMessageStream } from 'ai'
import { expect, it } from 'vitest'

import type { CherryUIMessage } from '@shared/data/types/message'

import { Agent } from '../../Agent'

it.each([
  { scenario: 'exact provider split', reported: 17, afterAnswer: false },
  { scenario: 'unreported provider split', reported: undefined, afterAnswer: false },
  { scenario: 'reasoning emitted after answer', reported: 59, afterAnswer: true }
])('tracks only pre-answer thinking and handles $scenario', async ({ reported, afterAnswer }) => {
  const continueThinking = Promise.withResolvers<void>()
  const beginAnswer = Promise.withResolvers<void>()
  const continueAnswer = Promise.withResolvers<void>()
  const reportUsage = Promise.withResolvers<void>()
  const server = createServer(async (request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta: object, finish_reason: string | null, usage?: object) => {
      const event = {
        id: 'local-stream',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'deepseek-reasoner',
        choices: [{ index: 0, delta, finish_reason }],
        usage
      }
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    send(
      { role: 'assistant', reasoning_content: 'For a rectangle of fixed perimeter, compare the side lengths.' },
      null
    )
    await continueThinking.promise
    send({ content: ' ' }, null)
    send({ reasoning_content: 'Set the sides to x and p minus x, then inspect the resulting concave quadratic.' }, null)
    await beginAnswer.promise
    send({ content: 'The area is greatest when the sides are equal.' }, null)
    await continueAnswer.promise
    if (afterAnswer)
      send({ reasoning_content: 'This post-answer paragraph must stay outside the displayed count.' }, null)
    send({ content: ' The rectangle is therefore a square.' }, null)
    await reportUsage.promise
    send({}, 'stop', {
      prompt_tokens: 11,
      completion_tokens: 75,
      total_tokens: 86,
      ...(reported !== undefined && { completion_tokens_details: { reasoning_tokens: reported } })
    })
    response.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const { port } = server.address() as AddressInfo
  const agent = new Agent({
    providerId: 'deepseek',
    providerSettings: { apiKey: 'local-test-key', baseURL: `http://127.0.0.1:${port}/v1` },
    modelId: 'deepseek-reasoner',
    options: { maxRetries: 0 }
  })

  let firstEstimate = 0
  let beforeAnswer = 0
  let duringAnswer = 0
  let finalMessage: CherryUIMessage | undefined
  try {
    const stream = agent.stream(
      [{ id: 'question', role: 'user', parts: [{ type: 'text', text: 'What rectangle maximizes area?' }] }],
      AbortSignal.timeout(3_000)
    )
    for await (const message of readUIMessageStream<CherryUIMessage>({ stream, terminateOnError: true })) {
      finalMessage = message
      const thinking = message.metadata?.thinkingTokens
      const text = message.parts.findLast((part) => part.type === 'text')?.text ?? ''
      if (thinking?.estimated && !firstEstimate && thinking.count > 0) {
        firstEstimate = thinking.count
        continueThinking.resolve()
      } else if (thinking?.estimated && thinking.count > firstEstimate && !beforeAnswer) {
        beforeAnswer = thinking.count
        beginAnswer.resolve()
      }
      if (text.includes('greatest')) continueAnswer.resolve()
      if (text.includes('therefore') && !duringAnswer) {
        duringAnswer = thinking?.count ?? 0
        reportUsage.resolve()
      }
    }
  } finally {
    continueThinking.resolve()
    beginAnswer.resolve()
    continueAnswer.resolve()
    reportUsage.resolve()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  expect(firstEstimate).toBeGreaterThan(0)
  expect(beforeAnswer).toBeGreaterThan(firstEstimate)
  expect(duringAnswer).toBe(beforeAnswer)
  const estimated = reported === undefined || afterAnswer
  expect(finalMessage?.metadata).toMatchObject({
    thinkingTokens: { count: estimated ? beforeAnswer : reported, estimated },
    stats: { outputTokens: 75 }
  })
  if (afterAnswer) {
    expect(JSON.stringify(finalMessage?.parts)).toContain('This post-answer paragraph')
    expect(finalMessage?.metadata?.stats?.outputTokenDetails?.reasoningTokens).toBe(reported)
  }
})
