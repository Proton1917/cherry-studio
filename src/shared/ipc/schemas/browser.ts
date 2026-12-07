import * as z from 'zod'

import type { BrowserCursorState } from '../../types/browserCursor'
import { defineRoute } from '../define'
import { BrowserImportOptionsSchema, BrowserImportResultSchema, BrowserImportSourceSchema } from './browserImport'

export const browserRequestSchemas = {
  'browser.import.sources': defineRoute({ input: z.void(), output: z.array(BrowserImportSourceSchema) }),
  'browser.import.run': defineRoute({ input: BrowserImportOptionsSchema, output: BrowserImportResultSchema }),
  'browser.data.clear': defineRoute({
    input: z.strictObject({ kind: z.enum(['site_data', 'cache', 'history']) }),
    output: z.void()
  }),
  'browser.input.focused': defineRoute({
    input: z.strictObject({
      sessionId: z.uuid(),
      scope: z.enum(['agent', 'topic']).optional(),
      tabId: z.uuid(),
      requestId: z.uuid(),
      status: z.enum(['focused', 'background', 'unavailable'])
    }),
    output: z.void()
  })
}

export type BrowserEventSchemas = {
  'browser.input.focus_requested': {
    sessionId: string
    scope: 'agent' | 'topic'
    tabId: string
    requestId: string
    expiresAt: number
  }
  'browser.cursor.state': BrowserCursorState
  'browser.guest.ensure_requested': {
    sessionId: string
    scope?: 'agent' | 'topic'
    url?: string
    pageId: string
    action: 'create' | 'navigate'
    activate: boolean
  }
  'browser.pane.open_requested': { sessionId: string; scope?: 'agent' | 'topic'; url?: string; pageId?: string }
  'browser.page.execution': {
    sessionId: string
    scope: 'agent' | 'topic'
    pageId: string
    tabId: string
    executing: boolean
    webviewId: number
  }
}
