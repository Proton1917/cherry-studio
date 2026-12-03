import { mockMainLoggerService } from '@test-mocks/MainLoggerService'
import { describe, expect, it } from 'vitest'

import { logAiFailure } from '@main/ai/errorReporting'
import { serializeError } from '@main/ai/utils/serializeError'
import { IpcError } from '@shared/ipc/errors/IpcError'
import { getSentryLogContext } from '@shared/utils/sentry'

describe('runtime reporting decisions', () => {
  it('preserves ownership across repeated logging and IPC without exposing provider payloads', () => {
    mockMainLoggerService.error.mockClear()
    const error = Object.assign(new Error('private conversation content'), {
      responseBody: 'private conversation content'
    })
    const facts = { source: 'application', kind: 'defect', reason: 'chat_stream_failure', outcome: 'failed' } as const
    logAiFailure(mockMainLoggerService, 'Chat failed', error, 'chat.stream', facts)
    const first = mockMainLoggerService.error.mock.calls[0][1]
    expect(getSentryLogContext({ ...first, level: 'error' })).toBeDefined()
    expect(JSON.stringify(first)).not.toContain('private conversation content')
    logAiFailure(mockMainLoggerService, 'Chat failed again', error, 'chat.stream', facts)
    expect(getSentryLogContext({ ...mockMainLoggerService.error.mock.calls[1][1], level: 'error' })).toBeUndefined()
    expect(serializeError(error).reportingHandled).toBe(true)
    const received = IpcError.fromJSON({ code: 'INTERNAL', message: 'Failure', reportingHandled: true })
    expect(
      getSentryLogContext({ level: 'error', stack: received.stack, reportingHandled: received.reportingHandled })
    ).toBeUndefined()
  })
})
