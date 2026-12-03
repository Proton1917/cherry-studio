import { randomUUID } from 'node:crypto'

import { application } from '@application'
import { temporaryChatService } from '@data/services/TemporaryChatService'
import { readToolResult } from '@main/ai/messages/toolResultRead'
import { generateProfileStarters } from '@main/ai/profileStarters'
import { AiStreamAdmissionError, type MainDispatchRequest, persistentChatContextProvider } from '@main/ai/streamManager'
import type { ProjectionNotification } from '@shared/ai/messageProjection'
import { ErrorCode, isDataApiError } from '@shared/data/api/errors'
import { aiErrorCodes } from '@shared/ipc/errors/ai'
import { IpcError } from '@shared/ipc/errors/IpcError'
import type { aiRequestSchemas } from '@shared/ipc/schemas/ai'
import type { IpcHandlersFor, WindowId } from '@shared/ipc/types'

import { exposeAiError } from './exposeAiError'

async function exposeAiStreamAdmission<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op()
  } catch (error) {
    if (error instanceof AiStreamAdmissionError) {
      throw new IpcError(aiErrorCodes.AI_STREAM_ADMISSION_REJECTED, error.reason, { reason: error.reason })
    }
    throw error
  }
}

/**
 * The caller window's `WebContents`, resolved from its WindowId — the stream listener
 * needs the raw `WebContents` for its directed `send` + liveness, which IpcApi hides
 * behind `senderId`. `undefined` when the sender is not a managed window (null senderId
 * or window already gone); stream open/attach reject on that, detach treats it as a no-op.
 */
function senderWebContents(senderId: WindowId | null): Electron.WebContents | undefined {
  if (senderId == null) return undefined
  return application.get('WindowManager').getWindow(senderId)?.webContents
}

export const aiHandlers: IpcHandlersFor<typeof aiRequestSchemas> = {
  'ai.topic.estimate_context': async ({ topicId, anchorId, modelId, fillsAnchor }) => {
    if (temporaryChatService.hasTopic(topicId)) return null
    try {
      return await persistentChatContextProvider.estimateContextPreview(topicId, anchorId, modelId, fillsAnchor)
    } catch (error) {
      if (isDataApiError(error) && error.code === ErrorCode.NOT_FOUND) return null
      throw error
    }
  },

  'ai.projection.attach': ({ target, subscriptionId }, { senderId }) => {
    const sender = senderWebContents(senderId)
    if (!sender || senderId === null) throw new Error('Projection subscription requires a window')
    const send = (update: ProjectionNotification) =>
      application.get('IpcApiService').send(senderId, 'ai.projection.changed', { subscriptionId, update })
    return application.get('AiStreamManager').attachProjection(sender, target.topicId, subscriptionId, send)
  },
  'ai.projection.detach': async ({ subscriptionId }, { senderId }) => {
    const sender = senderWebContents(senderId)
    if (!sender) return
    application.get('AiStreamManager').detachProjection(sender, subscriptionId)
  },
  // ── One-shot model calls — AiService owns the provider clients. ──
  // A renderer one-shot call has no topic; it is its own conversation.
  'ai.text.generate': ({ requestId, streamDeltas, ...request }, { senderId }) => {
    const generate = { ...request, conversation: { id: `one-shot:${randomUUID()}` } }
    return exposeAiError('ai.text.generate', () => {
      if (requestId && streamDeltas && senderId) {
        return application
          .get('AiService')
          .runTextStreamRequest(requestId, generate, (delta) =>
            application.get('IpcApiService').send(senderId, 'ai.text.delta', { requestId, delta })
          )
      }
      return requestId
        ? application.get('AiService').runTextRequest(requestId, generate)
        : application.get('AiService').generateText(generate)
    })
  },
  'ai.profile_starters.generate': (input) =>
    exposeAiError('ai.profile_starters.generate', () => generateProfileStarters(input)),
  'ai.text.abort': async ({ requestId }) => {
    application.get('AiService').abortRequest(requestId)
  },
  'ai.embedding.embed_many': (request) =>
    exposeAiError('ai.embedding.embed_many', () => application.get('AiService').embedMany(request)),
  'ai.image.generate': ({ requestId, payload }) =>
    exposeAiError('ai.image.generate', () => application.get('AiService').runImageRequest(requestId, payload)),
  'ai.image.abort': async ({ requestId }) => {
    application.get('AiService').abortRequest(requestId)
  },

  // ── Provider model catalog & reachability probe. ──
  'ai.provider.model.list': (request) =>
    exposeAiError('ai.provider.model.list', () => application.get('AiService').listModels(request)),
  'ai.provider.model.check': (request) =>
    exposeAiError('ai.provider.model.check', () => application.get('AiService').checkModel(request)),

  // ── Streaming chat — delegate to AiStreamManager, which owns the stream registry. ──
  'ai.stream.open': async (request, { senderId }) => {
    if (!senderId) throw new Error('ai.stream.open requires a managed window')
    const wc = senderWebContents(senderId)
    if (!wc) throw new Error('ai.stream.open requires a managed window')
    const dispatchRequest: MainDispatchRequest = { ...request, interactionWindowId: senderId }
    return exposeAiStreamAdmission(() => application.get('AiStreamManager').dispatchCommand(dispatchRequest))
  },
  'ai.stream.attach': async (request, { senderId }) => {
    const wc = senderWebContents(senderId)
    if (!wc) throw new Error('ai.stream.attach requires a managed window')
    return application.get('AiStreamManager').attach(wc, request)
  },
  'ai.stream.detach': async (request, { senderId }) => {
    // Best-effort: a gone window has no listener to remove, so a missing WebContents is a no-op.
    const wc = senderWebContents(senderId)
    if (wc) application.get('AiStreamManager').detach(wc, request)
  },
  'ai.stream.abort': async ({ topicId }) => {
    await application.get('AiStreamManager').abortAndDrain(topicId, 'user-requested')
  },

  // ── Tool calls — deferred output lookup + approval decisions. ──
  'ai.tool.get_result': readToolResult,
  // The continuation dispatch streams to the caller window, so it needs that window's WebContents.
  'ai.tool.respond_approval': (payload, { senderId }) =>
    application.get('AiService').respondToolApproval(payload, senderWebContents(senderId)),

  'ai.temporary_topic.create': async (dto) => temporaryChatService.createTopic(dto),
  'ai.temporary_topic.delete': async ({ id }) => {
    temporaryChatService.deleteTopic(id)
  },
  'ai.temporary_topic.persist': async ({ id }) => {
    temporaryChatService.persist(id)
  }
}
