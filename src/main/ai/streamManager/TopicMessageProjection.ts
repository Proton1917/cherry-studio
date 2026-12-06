import { cloneObservationValue } from '@cherrystudio/agent-runtime'
import { MessageProjection } from '@main/ai/messages/MessageProjection'
import { toExecutionFailure } from '@shared/ai/executionFailure'
import type { ExecutionId } from '@shared/ai/executionIdentity'
import { projectPersistenceFailures } from '@shared/ai/messageProjection'
import type { MessageProjectionView, ProjectedExecution, TopicProjectionState } from '@shared/ai/messageProjection'
import type { ActiveExecution } from '@shared/ai/transport'
import type { CherryUIMessage } from '@shared/data/types/message'
import type { ErrorPartData } from '@shared/data/types/uiParts'

import { finalizeInterruptedParts } from './persistence/PersistenceBackend'
import type { StreamDoneResult, StreamErrorResult, StreamListener, StreamPausedResult } from './types'

/** One live overlay per topic; saved history stays in its existing message store. */
export class TopicMessageProjection extends MessageProjection<TopicProjectionState> implements StreamListener {
  readonly id = 'message-projection'
  private readonly executions = new Map<ExecutionId, ProjectedExecution>()
  private readonly messages = new Map<ExecutionId, CherryUIMessage>()
  private readonly stagedMessages = new Map<ExecutionId, CherryUIMessage>()

  constructor(
    readonly topicId: string,
    /** Accepts a native message and returns an immutable compact projection. */
    private readonly project: (message: CherryUIMessage) => CherryUIMessage
  ) {
    super({ kind: 'topic', topicId, executions: [], messages: [] })
  }

  begin(executions: readonly ActiveExecution[], replace: boolean): void {
    this.flush()
    if (replace) {
      this.executions.clear()
      this.messages.clear()
      this.stagedMessages.clear()
    }
    for (const execution of executions) {
      this.executions.set(execution.executionId, {
        executionId: execution.executionId,
        attemptId: execution.attemptId,
        anchorMessageId: execution.anchorMessageId,
        status: 'active'
      })
      this.messages.delete(execution.executionId)
      this.stagedMessages.delete(execution.executionId)
    }
    this.publish(true)
  }

  override snapshot(): MessageProjectionView<TopicProjectionState> {
    return projectPersistenceFailures(super.snapshot())
  }

  accumulate(modelId: ExecutionId, attemptId: number, message: CherryUIMessage): void {
    const execution = this.executions.get(modelId)
    if (!execution || execution.attemptId !== attemptId || execution.status !== 'active') return
    const id = execution.anchorMessageId ?? message.id
    if (message.parts.every((part) => part.type === 'text' || part.type === 'reasoning')) {
      this.stagedMessages.set(modelId, cloneObservationValue({ ...message, id }))
      if (execution.messageId !== id) this.executions.set(modelId, { ...execution, messageId: id })
    } else {
      this.setMessage(execution, message)
    }
    this.publish()
  }

  onChunk(): void {}
  isAlive(): boolean {
    return true
  }
  onDone(result: StreamDoneResult): void {
    this.complete(result, 'done')
  }
  onPaused(result: StreamPausedResult): void {
    this.complete(result, 'paused')
  }
  onError(result: StreamErrorResult): void {
    if (result.persistence?.status === 'failed') {
      this.persistenceFailed(result.modelId, result.attemptId, result.userMessageId, {
        ...result.error,
        executionFailure: result.persistence.failure
      })
    } else this.complete(result, 'error')
  }

  private materializeStaged(): void {
    if (this.stagedMessages.size === 0) return
    for (const [executionId, staged] of this.stagedMessages) {
      if (this.executions.has(executionId)) {
        this.messages.set(executionId, this.project(staged))
      }
    }
    this.stagedMessages.clear()
  }

  private persistenceFailed(
    modelId: ExecutionId | undefined,
    attemptId: number | undefined,
    userMessageId: string | undefined,
    persistenceError: ErrorPartData
  ): void {
    this.materializeStaged()
    this.flush()
    for (const execution of this.executions.values()) {
      if (
        (modelId && modelId !== execution.executionId) ||
        (attemptId !== undefined && attemptId !== execution.attemptId)
      )
        continue
      const sdkBody = this.messages.get(execution.executionId)
      if (sdkBody) this.setMessage(execution, { ...sdkBody, parts: finalizeInterruptedParts(sdkBody.parts, 'error') })
      this.executions.set(execution.executionId, {
        ...execution,
        status: 'unresolved',
        savedMessageId: undefined,
        userMessageId,
        messageId: execution.messageId ?? execution.anchorMessageId ?? crypto.randomUUID(),
        persistenceError
      })
    }
    this.publish(true)
  }

  private complete(
    result: StreamDoneResult | StreamPausedResult | StreamErrorResult,
    status: 'done' | 'paused' | 'error'
  ): void {
    this.materializeStaged()
    for (const execution of this.executions.values()) {
      if (result.modelId && result.modelId !== execution.executionId) continue
      if (result.attemptId !== undefined && result.attemptId !== execution.attemptId) continue
      this.stagedMessages.delete(execution.executionId)
      let message = result.finalMessage ?? this.messages.get(execution.executionId)
      if (result.status === 'error' && !message?.parts.some((part) => part.type === 'data-error')) {
        message = {
          id: message?.id ?? execution.anchorMessageId ?? crypto.randomUUID(),
          role: 'assistant',
          ...message,
          parts: [
            ...(message?.parts ?? []),
            {
              type: 'data-error',
              data: {
                ...result.error,
                executionFailure: result.failure ?? toExecutionFailure(result.error, result.modelId)
              }
            }
          ]
        }
      }
      if (message) {
        message = {
          ...message,
          parts: finalizeInterruptedParts(message.parts, result.status)
        }
        this.setMessage(execution, message)
      }
      const terminal = {
        ...this.executions.get(execution.executionId)!,
        userMessageId: result.userMessageId,
        status,
        savedMessageId: result.persistence?.status === 'saved' ? result.persistence.message.messageId : undefined
      }
      this.executions.set(execution.executionId, terminal)
    }
    this.publish(true)
  }

  private setMessage(execution: ProjectedExecution, message: CherryUIMessage): void {
    const id = execution.anchorMessageId ?? message.id
    this.stagedMessages.delete(execution.executionId)
    this.messages.set(execution.executionId, this.project({ ...message, id }))
    if (execution.messageId !== id) this.executions.set(execution.executionId, { ...execution, messageId: id })
  }

  private publish(immediate = false): void {
    this.updateAccepted(() => {
      this.materializeStaged()
      return {
        ...this.state(),
        messages: [...this.messages.values()]
      }
    }, immediate)
  }

  private state(): TopicProjectionState {
    return { kind: 'topic', topicId: this.topicId, executions: [...this.executions.values()] }
  }
}
