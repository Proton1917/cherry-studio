import { convertAsyncIteratorToReadableStream, EventSourceParserStream } from '@ai-sdk/provider-utils'

import { loggerService } from '@logger'
import type { MessageData } from '@shared/data/types/message'

import {
  continuePersistentResponsesRequest,
  createPersistentResponsesRequest,
  pendingToolOutputs,
  type PersistentResponsesRequest,
  readPersistentDeadline,
  type ResponseItem
} from './openAIPersistentReasoning'

type Checkpoint = NonNullable<MessageData['persistentCheckpoint']>
const logger = loggerService.withContext('persistentResponses')
interface PersistentRun {
  route: string
  signal: AbortSignal
  checkpoint?: Checkpoint
  save: (checkpoint?: Checkpoint) => void
}

interface ResponseEvent {
  type: string
  sequence_number?: number
  item?: ResponseItem
  response?: {
    id: string
    output: ResponseItem[]
    incomplete_details?: { reason: string }
  }
}

export function createPersistentResponsesFetch(inner: typeof fetch, run: PersistentRun): typeof fetch {
  const { route, signal, save } = run
  if (run.checkpoint && run.checkpoint.route !== route) throw new Error('Persistent reasoning route changed.')
  let previous = run.checkpoint && createPersistentResponsesRequest(run.checkpoint)
  let deadline = run.checkpoint?.deadline
  let resumeId = run.checkpoint?.responseId
  let renew = run.checkpoint?.expired === true
  let expired = false

  return async (url, init) => {
    if (typeof init?.body !== 'string' || init.method !== 'POST') throw new Error('Expected a Responses POST.')
    if (expired) throw new Error('Persistent reasoning deadline reached.')
    const body = JSON.parse(init.body)
    const { input, tools, include, reasoning } = body
    const resuming = resumeId
    const background = !!resuming || body.background === true
    resumeId = undefined
    let request: PersistentResponsesRequest
    if (resuming && previous) {
      request = previous
    } else if (previous) {
      const results = pendingToolOutputs(previous.input, input)
      if (!results.length && !renew) throw new Error('Persistent reasoning has no new tool output.')
      request = continuePersistentResponsesRequest(previous, [], results, renew)
      if (!renew && deadline && Date.now() >= Date.parse(deadline)) {
        expired = true
        save(checkpoint(request))
        throw new Error('Persistent reasoning deadline reached.')
      }
    } else {
      request = createPersistentResponsesRequest({ input, tools, include, summary: reasoning?.summary })
    }
    renew = false
    const endpoint = new URL(url instanceof Request ? url.url : url)
    const responseUrl = (id: string, cancel = false) => {
      const target = new URL(endpoint)
      target.pathname = target.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(id) + (cancel ? '/cancel' : '')
      return target
    }
    const retrieve = async (id: string, cursor?: number) => {
      const target = responseUrl(id)
      target.searchParams.set('stream', 'true')
      if (cursor !== undefined) target.searchParams.set('starting_after', String(cursor))
      // 只限制重新建立连接的时间，响应流可持续到服务器截止时间。
      const connection = new AbortController()
      const timer = setTimeout(() => connection.abort(), 30000)
      try {
        return await inner(target, {
          method: 'GET',
          headers: init.headers,
          signal: AbortSignal.any([signal, connection.signal])
        })
      } finally {
        clearTimeout(timer)
      }
    }
    async function cancel(id: string) {
      const cancelled = await inner(responseUrl(id, true), {
        method: 'POST',
        headers: init?.headers,
        signal: AbortSignal.timeout(15000)
      })
      if (!cancelled.ok) throw new Error('Background cancellation failed (HTTP ' + cancelled.status + ').')
      save()
    }
    function checkpoint(current: PersistentResponsesRequest, responseId?: string): Checkpoint {
      return {
        route,
        expired,
        responseId,
        deadline,
        input: current.input,
        tools: current.tools,
        include: current.include,
        summary: current.reasoning.summary
      }
    }

    // 在 SDK 完成参数筛选后替换协议字段，保留本次请求的 instructions、输出限制和服务档位。
    for (const key of [
      'previous_response_id',
      'conversation',
      'truncation',
      'background_options',
      'reasoning_effort',
      'reasoning_mode'
    ])
      delete body[key]
    const response = resuming
      ? await retrieve(resuming)
      : await inner(url, {
          ...init,
          body: JSON.stringify({
            ...body,
            ...request,
            model: body.model,
            stream: true,
            ...(background && { background })
          })
        })
    if (!response.ok || !response.body) return response
    const encoder = new TextEncoder()

    async function* events() {
      let current = response
      let id = resuming
      let cursor: number | undefined
      let terminal = false
      let reconnects = 0
      try {
        while (!terminal) {
          const reader = current
            .body!.pipeThrough(new TextDecoderStream())
            .pipeThrough(new EventSourceParserStream())
            .getReader()
          try {
            while (true) {
              const { value, done } = await reader.read()
              if (done || value.data === '[DONE]') break
              const event: ResponseEvent = JSON.parse(value.data)
              if (event.type === 'keepalive') continue
              if (event.sequence_number !== undefined) cursor = event.sequence_number
              if (event.type === 'response.created' && event.response) {
                id = event.response.id
                if (background) save(checkpoint(request, id))
              } else if (event.item?.type === 'reasoning_deadline') {
                const updated = readPersistentDeadline([event.item], deadline)
                if (updated !== deadline) {
                  deadline = updated
                  if (background) save(checkpoint(request, id))
                }
              } else if (
                (event.type === 'response.completed' || event.type === 'response.incomplete') &&
                event.response
              ) {
                terminal = true
                const { output, incomplete_details } = event.response
                deadline = readPersistentDeadline(output, deadline)
                previous = continuePersistentResponsesRequest(request, output, [])
                expired = incomplete_details?.reason === 'reasoning_deadline_exceeded'
                const awaitingTools = output.some(
                  (item) => item.type === 'function_call' || item.type === 'custom_tool_call'
                )
                if (!deadline && !expired)
                  throw new Error('The provider did not return a persistent reasoning deadline.')
                save(expired || awaitingTools ? checkpoint(previous) : undefined)
                if (expired) throw new Error('Persistent reasoning deadline reached. Retry to renew for 24 hours.')
              } else if (
                event.type === 'response.failed' ||
                event.type === 'error' ||
                event.type === 'response.cancelled'
              ) {
                terminal = true
                save()
                if (event.type === 'response.cancelled') throw new Error('Background response was cancelled.')
              }
              yield encoder.encode('data: ' + value.data + '\n\n')
              if (terminal) return
            }
          } catch (error) {
            if (!(error instanceof TypeError) || terminal || signal.aborted || !id || !background || reconnects >= 2)
              throw error
          } finally {
            reader.releaseLock()
          }
          signal.throwIfAborted()
          if (!background || !id || reconnects >= 2) throw new Error('Responses stream interrupted before completion.')
          reconnects++
          current = await retrieve(id, cursor)
          if (!current.ok || !current.body)
            throw new Error('Failed to resume background response (HTTP ' + current.status + ').')
        }
      } finally {
        if (
          background &&
          !terminal &&
          id &&
          (signal.reason === 'user-requested' || signal.reason === 'remote-cancel')
        ) {
          await cancel(id).catch((error) =>
            logger.warn('Background cancellation failed; preserving checkpoint', { error })
          )
        }
      }
    }
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    headers.delete('content-encoding')
    return new Response(convertAsyncIteratorToReadableStream(events()), { headers, status: response.status })
  }
}
