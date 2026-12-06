import { useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Tooltip } from '@cherrystudio/ui'
import { GlassSelection } from '@cherrystudio/ui/components/primitives/glass-selection'
import { SidebarIcon } from '@renderer/components/app/sidebarIcons'
import { isMarkdownFilePreview, useOpenFilePreviewTab } from '@renderer/components/FilePreview'
import { useCommandHandler } from '@renderer/hooks/command'
import { useTabs } from '@renderer/hooks/tab'
import { useLeadingWindowControlsOverlay } from '@renderer/hooks/useLeadingWindowControlsOverlay'
import useMacTransparentWindow from '@renderer/hooks/useMacTransparentWindow'
import { useNativeFullscreen } from '@renderer/hooks/useNativeFullscreen'
import { ipcApi } from '@renderer/ipc'
import { isMac } from '@renderer/utils/platform'
import { cn } from '@renderer/utils/style'
import { isSettingsPath } from '@shared/data/types/settingsPath'
import { AbsoluteFilePathSchema } from '@shared/types/file'
import { MIN_WINDOW_HEIGHT, SECOND_MIN_WINDOW_WIDTH } from '@shared/utils/window'

import { createRecentRouteEntryFromTab, recordGlobalSearchRecentEntry } from '../GlobalSearch/globalSearchGroups'
import GlobalSearchPopup, { preloadGlobalSearchPanel } from '../GlobalSearch/GlobalSearchPopup'
import { NotificationCenterProvider } from '../NotificationCenter'
import { ResourceViewSourceProvider } from '../ResourceViewSourceProvider'
import { MainWindowTitleBar } from './MainWindowTitleBar'
import { WindowPageRouter } from './WindowPageRouter'

// Routes whose pages stay usable below the global minimum window width.
const isCompactMinWidthRoute = (url?: string): boolean => !!url && url.startsWith('/app/chat')

const workspaceApps = [
  { route: '/app/chat', icon: 'assistants', label: 'agent.session.group.conversation' },
  { route: '/app/translate', icon: 'translate', label: 'title.translate' },
  { route: '/app/paintings', icon: 'paintings', label: 'title.paintings' },
  { route: '/app/knowledge', icon: 'knowledge', label: 'title.knowledge' }
] as const

export const AppShell = () => (
  <NotificationCenterProvider>
    <AppShellContent />
  </NotificationCenterProvider>
)

const AppShellContent = () => {
  const isMacTransparentWindow = useMacTransparentWindow()
  const openFilePreviewTab = useOpenFilePreviewTab()

  useEffect(() => {
    const handleWindowDragOver = (event: DragEvent): void => {
      if (!event.defaultPrevented && event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    const handleWindowDrop = (event: DragEvent): void => {
      const transfer = event.dataTransfer
      if (event.defaultPrevented || !transfer || transfer.files.length !== 1) return
      if (
        Array.from(transfer.items ?? []).some((item) => item.kind === 'file' && item.webkitGetAsEntry?.()?.isDirectory)
      )
        return
      const path = AbsoluteFilePathSchema.safeParse(window.api.file.getPathForFile(transfer.files[0]))
      if (!path.success || !isMarkdownFilePreview(path.data)) return
      event.preventDefault()
      openFilePreviewTab(path.data)
    }
    window.addEventListener('dragover', handleWindowDragOver)
    window.addEventListener('drop', handleWindowDrop)
    return () => {
      window.removeEventListener('dragover', handleWindowDragOver)
      window.removeEventListener('drop', handleWindowDrop)
    }
  }, [openFilePreviewTab])
  const { t } = useTranslation()
  const { activeTab, closeTab, detachTab, openTab } = useTabs()
  const activeApp = workspaceApps.find(({ route }) => activeTab?.url.startsWith(route))
  const isSettingsTabActive = isSettingsPath(activeTab?.url)
  const isFullscreen = useNativeFullscreen()
  const hasLeadingWindowControls = useLeadingWindowControlsOverlay()
  const handleOpenGlobalSearch = useCallback(() => {
    if (isSettingsTabActive) return
    void GlobalSearchPopup.show()
  }, [isSettingsTabActive])

  const closeWindow = useCallback(() => {
    void ipcApi.request('window.close')
  }, [])

  useCommandHandler('app.search', handleOpenGlobalSearch, { allowInKeyboardLayer: true })
  useCommandHandler('tab.close', closeWindow, { enabled: !isMac, allowInKeyboardLayer: true })

  useEffect(() => {
    if (isSettingsTabActive) {
      GlobalSearchPopup.hide()
    }
  }, [isSettingsTabActive])

  useEffect(() => {
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(() => preloadGlobalSearchPanel?.(), { timeout: 3000 })
      return () => window.cancelIdleCallback(idleId)
    }
    const timerId = window.setTimeout(() => preloadGlobalSearchPanel?.(), 2000)
    return () => window.clearTimeout(timerId)
  }, [])

  const activeTabAllowsCompactWidth = isCompactMinWidthRoute(activeTab?.url)
  useEffect(() => {
    if (!activeTabAllowsCompactWidth) return
    void ipcApi.request('window.main.set_minimum_size', { width: SECOND_MIN_WINDOW_WIDTH, height: MIN_WINDOW_HEIGHT })
    return () => {
      void ipcApi.request('window.main.reset_minimum_size')
    }
  }, [activeTabAllowsCompactWidth])

  const recordRouteVisit = useCallback((tab: typeof activeTab, lastAccessTime = tab?.lastAccessTime) => {
    if (!tab) return

    const entry = createRecentRouteEntryFromTab(tab, lastAccessTime)
    if (!entry) return

    recordGlobalSearchRecentEntry(entry)
  }, [])

  useEffect(() => {
    recordRouteVisit(activeTab)
  }, [activeTab, recordRouteVisit])

  const titleBar = (
    <MainWindowTitleBar
      activeTabId={activeTab?.id ?? 'home'}
      isFullscreen={isFullscreen}
      showBack={!!activeTab && !activeApp}
      showDetach={!isSettingsTabActive}
      closeTab={closeTab}
      detachTab={detachTab}
    />
  )

  const contentArea = (
    <>
      <div className={cn('flex min-h-0 min-w-0 flex-1', !isMac && 'px-1.5 pb-1.5')}>
        {!isSettingsTabActive && (
          <GlassSelection
            as="nav"
            orientation="vertical"
            value={activeApp?.route}
            aria-label={t('title.apps')}
            className="mac-glass-sidebar flex w-11 shrink-0 flex-col items-center gap-1 pt-1 pr-1">
            {workspaceApps.map((app) => (
              <Tooltip key={app.route} content={t(app.label)} placement="right">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t(app.label)}
                  aria-current={activeApp === app ? 'page' : undefined}
                  data-glass-choice={app.route}
                  className="size-9 rounded-xl text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
                  onClick={() => {
                    if (activeApp !== app) openTab(app.route)
                  }}>
                  <SidebarIcon icon={app.icon} active={activeApp === app} size={18} />
                </Button>
              </Tooltip>
            ))}
          </GlassSelection>
        )}
        <main
          data-ui="app.content"
          data-page-url={activeTab?.url}
          className={cn(
            'relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background',
            !isMac && 'rounded-[12px] border-[0.5px] border-border'
          )}>
          <ResourceViewSourceProvider>
            {activeTab && <WindowPageRouter pageId={activeTab.id} />}
          </ResourceViewSourceProvider>
        </main>
      </div>
    </>
  )

  useEffect(() => {
    if (isSettingsTabActive) {
      document.documentElement.style.setProperty('--notification-left', '6px')
      return () => {
        document.documentElement.style.removeProperty('--notification-left')
      }
    }
    document.documentElement.style.removeProperty('--notification-left')
    return undefined
  }, [isSettingsTabActive])

  const contentColumn = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {titleBar}
      {contentArea}
    </div>
  )

  // Leading Linux WCO controls take the top-left corner like macOS traffic lights do.
  if (!isMac && !hasLeadingWindowControls) {
    return (
      <div
        data-ui="app.shell"
        className={cn(
          'flex h-screen w-screen flex-row overflow-hidden text-foreground',
          isMacTransparentWindow ? 'bg-transparent' : 'bg-sidebar'
        )}>
        {contentColumn}
      </div>
    )
  }

  return (
    <div
      data-ui="app.shell"
      className={cn(
        'relative flex h-screen w-screen flex-row overflow-hidden text-foreground',
        isMacTransparentWindow ? 'bg-transparent' : 'bg-sidebar'
      )}>
      {!isFullscreen && (
        <div
          aria-hidden="true"
          data-testid="macos-traffic-light-drag-region"
          className="pointer-events-none absolute top-0 left-0 h-11 w-[env(titlebar-area-x)] [-webkit-app-region:drag]"
        />
      )}
      {contentColumn}
    </div>
  )
}
