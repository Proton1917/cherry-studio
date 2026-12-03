import { application } from '@application'
import type { webviewRequestSchemas } from '@shared/ipc/schemas/webview'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const webviewHandlers: IpcHandlersFor<typeof webviewRequestSchemas> = {
  'webview.debugging.get_state': async ({ webviewId }, { senderId }) =>
    application.get('WebviewService').getDebuggingState(webviewId, senderId),
  'webview.set_spell_check_enabled': async ({ webviewId, isEnable }, { senderId }) =>
    application.get('WebviewService').setSpellCheckerEnabled(webviewId, isEnable, senderId),
  'webview.set_visible': async ({ webviewId, visible }, { senderId }) =>
    application.get('WebviewService').setGuestVisible(webviewId, visible, senderId),
  'webview.export_annotations': async (input, { senderId }) =>
    application.get('WebviewService').exportAnnotations(input, senderId)
}
