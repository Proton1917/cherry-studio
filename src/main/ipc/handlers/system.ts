import { nativeTheme } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import { openRequestPath } from '@main/services/file'
import {
  getScreenCapturePermissionStatus,
  openScreenCaptureSettings,
  requestScreenCapturePermission
} from '@main/utils/screenCapturePermission'
import { getDeviceType } from '@main/utils/system'
import { ThemeMode } from '@shared/data/preference/preferenceTypes'
import type { systemRequestSchemas } from '@shared/ipc/schemas/system'
import type { IpcHandlersFor } from '@shared/ipc/types'

const logger = loggerService.withContext('systemHandlers')

/**
 * System-domain handlers. Most are stateless host-environment queries; `toggle_dev_tools`
 * acts on the caller window, resolved from `ctx.senderId` via WindowManager (the legacy
 * handler used `BrowserWindow.fromWebContents(event.sender)`).
 *
 * The three screen-recording routes are resident on all platforms — the screenshot module
 * already answers 'authorized' and no-ops off darwin, so no branch is needed here.
 * `request_screen_capture` returns the status re-read after prompting, which is the only
 * way the caller can tell granted from denied from "the prompt never appeared".
 *
 * The `system.shell.*` routes act on app-level OS resources and ignore `IpcContext` (they are not
 * scoped to the caller's window). `open_path` goes through the file module's `openRequestPath` so an
 * unusable path can never reach Electron's Linux `shell.openPath`. Both URL routes delegate
 * validation and external-application confirmation to MainWindowService.openWebsite.
 */
export const systemHandlers: IpcHandlersFor<typeof systemRequestSchemas> = {
  'system.get_device_type': async () => getDeviceType(),
  'system.get_native_theme': async () => (nativeTheme.shouldUseDarkColors ? ThemeMode.dark : ThemeMode.light),
  'system.toggle_dev_tools': async (_input, { senderId }) => {
    if (!senderId) return
    const webContents = application.get('WindowManager').getWindow(senderId)?.webContents
    if (!webContents) return
    if (webContents.isDevToolsOpened()) {
      webContents.closeDevTools()
    } else {
      webContents.openDevTools({ mode: 'bottom' })
    }
  },
  'system.get_fonts': async () => {
    try {
      const { default: fontList } = await import('font-list')
      const fonts = await fontList.getFonts()
      return fonts.map((font: string) => font.replace(/^"(.*)"$/, '$1')).filter((font: string) => font.length > 0)
    } catch (error) {
      logger.error('Failed to get system fonts:', error as Error)
      return []
    }
  },
  'system.mac.screen_capture_status': async () => getScreenCapturePermissionStatus(),
  'system.mac.request_screen_capture': async () => requestScreenCapturePermission(),
  'system.mac.open_screen_capture_settings': async () => {
    openScreenCaptureSettings()
  },
  'system.shell.open_path': async (path) => {
    await openRequestPath(path, undefined, { channel: 'system.shell.open_path' })
  },
  'system.shell.open_external_website': async (input) => {
    const { url, options } = typeof input === 'string' ? { url: input, options: undefined } : input
    await application.get('MainWindowService').openWebsite(url, true, options)
  },
  'system.shell.open_website': async (url) => {
    await application.get('MainWindowService').openWebsite(url)
  }
}
