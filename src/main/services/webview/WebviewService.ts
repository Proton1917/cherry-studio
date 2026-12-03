import { promises as fs } from 'fs'

import { app, session, webContents } from 'electron'

import { application } from '@application'
import { BaseService, DependsOn, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import { getAppLanguage } from '@main/i18n'
import type { WindowId } from '@shared/ipc/types'
import type { WebviewAnnotation, WebviewAnnotationTarget } from '@shared/types/webviewAnnotation'
import {
  getWebviewPartition,
  PROVIDER_WEB_SESSION_PARTITION,
  WebviewSecurityProfile
} from '@shared/utils/webviewSecurity'

import { exportAnnotationDocument } from './annotationExport'
import { AnnotationSession } from './AnnotationSession'
import { HiddenGuestFreezer } from './HiddenGuestFreezer'
import { RemoteDebuggingMonitor } from './RemoteDebuggingMonitor'

const ANNOTATION_PARTITIONS = [
  getWebviewPartition(WebviewSecurityProfile.AgentBrowser),
  getWebviewPartition(WebviewSecurityProfile.AgentDevPreview),
  getWebviewPartition(WebviewSecurityProfile.AgentHtmlArtifact)
] as const

const isAnnotationCapableSession = (guestSession: Electron.Session) =>
  ANNOTATION_PARTITIONS.some((partition) => guestSession === session.fromPartition(partition))

interface ExportAnnotationsInput {
  webviewId: number
  documentSessionId: string
  target: WebviewAnnotationTarget
  annotations: WebviewAnnotation[]
}

@Injectable('WebviewService')
@DependsOn(['BrowserSessionService'])
@ServicePhase(Phase.WhenReady)
export class WebviewService extends BaseService {
  private readonly annotationSessions = new Map<number, AnnotationSession>()
  private debuggingMonitor?: RemoteDebuggingMonitor
  private debuggingRevision = 0
  private readonly debuggingTargets = new Map<string, number>()
  private readonly hiddenGuests = new HiddenGuestFreezer((guest) => this.isGuestDebugging(guest.id))

  protected async onInit() {
    this.initProviderSessionUserAgent()
    this.initWebviews()
    this.initDebuggingMonitor()
  }

  protected async onStop() {
    this.debuggingMonitor?.stop()
    this.hiddenGuests.dispose()
    const annotationSessions = [...this.annotationSessions.values()]
    for (const annotationSession of annotationSessions) annotationSession.dispose()
    await Promise.all(annotationSessions.map((annotationSession) => annotationSession.waitForIdle()))
    this.annotationSessions.clear()
  }

  private initDebuggingMonitor() {
    if (!app.commandLine.hasSwitch('remote-debugging-port')) return
    const monitor = new RemoteDebuggingMonitor(
      async () => {
        const configuredPort = Number(app.commandLine.getSwitchValue('remote-debugging-port'))
        if (Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort < 65535) return configuredPort
        const activePort = Number(
          (await fs.readFile(application.getPath('app.userdata', 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]
        )
        if (!Number.isInteger(activePort) || activePort < 1 || activePort > 65535) {
          throw new Error('Remote debugging port is not available')
        }
        return activePort
      },
      (targetId, attached) => {
        const revision = ++this.debuggingRevision
        const previousOwner = this.debuggingTargets.get(targetId)
        const guest = webContents.fromDevToolsTargetId(targetId)
        const owner =
          previousOwner ?? (guest && !guest.isDestroyed() && guest.getType() === 'webview' ? guest.id : undefined)
        if (!attached) this.debuggingTargets.delete(targetId)
        if (owner === undefined) return
        if (attached) this.debuggingTargets.set(targetId, owner)
        application.get('IpcApiService').broadcast('webview.debugging.changed', {
          webviewId: owner,
          attached: this.isGuestDebugging(owner),
          revision
        })
      }
    )
    this.debuggingMonitor = monitor
    this.registerDisposable(() => {
      monitor.stop()
      if (this.debuggingMonitor === monitor) this.debuggingMonitor = undefined
    })
    monitor.start()
  }

  getDebuggingState(webviewId: number, senderId: WindowId | null) {
    const guest = this.requireOwnedGuest(webviewId, senderId)
    return {
      attached: this.isGuestDebugging(guest.id),
      revision: this.debuggingRevision
    }
  }

  private isGuestDebugging(webviewId: number): boolean {
    for (const targetId of this.debuggingMonitor?.getAttachedTargetIds() ?? []) {
      let owner = this.debuggingTargets.get(targetId)
      if (owner === undefined) {
        const guest = webContents.fromDevToolsTargetId(targetId)
        if (guest && !guest.isDestroyed() && guest.getType() === 'webview') {
          owner = guest.id
          this.debuggingTargets.set(targetId, owner)
        }
      }
      if (owner === webviewId) return true
    }
    return false
  }

  private initProviderSessionUserAgent() {
    const providerSession = session.fromPartition(PROVIDER_WEB_SESSION_PARTITION)
    const originUA = providerSession.getUserAgent()
    const newUA = originUA.replace(/CherryStudio\/\S+\s/, '').replace(/Electron\/\S+\s/, '')

    providerSession.setUserAgent(newUA)
    providerSession.webRequest.onBeforeSendHeaders((details, cb) => {
      const language = getAppLanguage()
      // Only sign-in needs the native identity; application APIs must match the page UA.
      const isGoogleSignIn = new URL(details.url).hostname === 'accounts.google.com'
      const headers = {
        ...details.requestHeaders,
        'User-Agent': isGoogleSignIn ? originUA : newUA,
        'Accept-Language': `${language}, en;q=0.9, *;q=0.5`
      }
      cb({ requestHeaders: headers })
    })
    this.registerDisposable(() => providerSession.webRequest.onBeforeSendHeaders(null))
  }

  private initWebviews() {
    webContents.getAllWebContents().forEach((contents) => {
      if (contents.isDestroyed()) return
      this.initializeWebview(contents, true)
    })

    const handler = (_: Electron.Event, contents: Electron.WebContents) => {
      this.initializeWebview(contents)
    }
    app.on('web-contents-created', handler)
    this.registerDisposable(() => app.removeListener('web-contents-created', handler))
  }

  private initializeWebview(contents: Electron.WebContents, announceIfLoaded = false) {
    if (contents.isDestroyed()) return
    // Apply before the webview-only guard so popup windows on these sessions are covered too.
    if (
      contents.session === session.fromPartition(PROVIDER_WEB_SESSION_PARTITION) ||
      contents.session === session.fromPartition(getWebviewPartition(WebviewSecurityProfile.AgentBrowser))
    ) {
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    }
    if (contents.getType?.() !== 'webview' || !isAnnotationCapableSession(contents.session)) {
      return
    }
    const existing = this.annotationSessions.get(contents.id)
    if (existing?.isFor(contents)) return
    existing?.dispose()

    const annotationSession = new AnnotationSession(contents, () => {
      if (this.annotationSessions.get(contents.id) === annotationSession) {
        this.annotationSessions.delete(contents.id)
      }
    })
    this.annotationSessions.set(contents.id, annotationSession)
    if (announceIfLoaded && !contents.isLoadingMainFrame()) annotationSession.announce()
  }

  private findOwnedGuest(webviewId: number, senderId: WindowId | null): Electron.WebContents | null {
    const guest = webContents.fromId(webviewId)
    if (!guest || guest.isDestroyed()) return null

    const hostWindow = senderId ? application.get('WindowManager').getWindow(senderId) : undefined

    if (!hostWindow || guest.getType?.() !== 'webview' || guest.hostWebContents !== hostWindow.webContents) {
      throw new Error('The caller does not own this webview')
    }

    return guest
  }

  private requireOwnedGuest(webviewId: number, senderId: WindowId | null) {
    const guest = this.findOwnedGuest(webviewId, senderId)
    if (!guest) throw new Error('The caller does not own this webview')
    return guest
  }

  private requireOwnedAnnotationWebview(webviewId: number, senderId: WindowId | null) {
    const guest = this.findOwnedGuest(webviewId, senderId)
    if (!guest || !isAnnotationCapableSession(guest.session)) {
      throw new Error('The caller does not own this webview')
    }
    return guest
  }

  async exportAnnotations(input: ExportAnnotationsInput, senderId: WindowId | null): Promise<string> {
    const guest = this.requireOwnedAnnotationWebview(input.webviewId, senderId)
    const annotationSession = this.annotationSessions.get(input.webviewId)
    if (!annotationSession?.isFor(guest)) throw new Error('Annotation document session is stale')

    return annotationSession.run(input.documentSessionId, async (signal) => {
      const markdown = await exportAnnotationDocument({
        guest,
        target: input.target,
        annotations: input.annotations,
        signal
      })
      if (this.requireOwnedAnnotationWebview(input.webviewId, senderId) !== guest) {
        throw new Error('The caller does not own this webview')
      }
      return markdown
    })
  }

  setSpellCheckerEnabled(webviewId: number, isEnable: boolean, senderId: WindowId | null): void {
    this.findOwnedGuest(webviewId, senderId)?.session.setSpellCheckerEnabled(isEnable)
  }

  setGuestVisible(webviewId: number, visible: boolean, senderId: WindowId | null): void {
    const guest = this.findOwnedGuest(webviewId, senderId)
    if (guest) this.hiddenGuests.setVisible(guest, visible)
  }
}
