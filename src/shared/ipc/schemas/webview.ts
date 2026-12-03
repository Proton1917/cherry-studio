import * as z from 'zod'

import {
  WEBVIEW_ANNOTATION_LIMITS,
  WebviewAnnotationSchema,
  WebviewAnnotationTargetSchema
} from '@shared/types/webviewAnnotation'

import { defineRoute } from '../define'

/** 嵌入页面的宿主操作通过 webContents ID 指定目标。 */
export const webviewRequestSchemas = {
  'webview.debugging.get_state': defineRoute({
    input: z.strictObject({ webviewId: z.number().int().positive() }),
    output: z.strictObject({ attached: z.boolean(), revision: z.number().int().nonnegative() })
  }),
  'webview.set_spell_check_enabled': defineRoute({
    input: z.object({ webviewId: z.number(), isEnable: z.boolean() }),
    output: z.void()
  }),
  /** Host-side visibility; main freezes a guest that stays hidden. */
  'webview.set_visible': defineRoute({
    input: z.object({ webviewId: z.number(), visible: z.boolean() }),
    output: z.void()
  }),
  'webview.export_annotations': defineRoute({
    input: z
      .object({
        webviewId: z.number().int().positive(),
        documentSessionId: z.uuid(),
        target: WebviewAnnotationTargetSchema,
        annotations: z.array(WebviewAnnotationSchema).min(1).max(WEBVIEW_ANNOTATION_LIMITS.annotations)
      })
      .strict(),
    output: z.string().max(WEBVIEW_ANNOTATION_LIMITS.exportMarkdown)
  })
}

export type WebviewEventSchemas = {
  'webview.debugging.changed': { webviewId: number; attached: boolean; revision: number }
}
