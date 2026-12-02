import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Tooltip } from '@cherrystudio/ui'
import { SidebarIcon } from '@renderer/components/app/sidebarIcons'
import { isMarkdownFilePreview, useOpenFilePreviewTab } from '@renderer/components/FilePreview'
import { useCommandHandler } from '@renderer/hooks/command'
import { useTabs } from '@renderer/hooks/tab'
import { useLeadingWindowControlsOverlay } from '@renderer/hooks/useLeadingWindowControlsOverlay'
import useMacTransparentWindow from '@renderer/hooks/useMacTransparentWindow'
import { useNativeFullscreen } from '@renderer/hooks/useNativeFullscreen'
import { ipcApi } from '@renderer/ipc'
import { isMac } from '@renderer/utils/platform'
import { getDefaultRouteTitle, isPageTitledRoute } from '@renderer/utils/routeTitle'
import { cn } from '@renderer/utils/style'
import { isSettingsPath } from '@shared/data/types/settingsPath'
import { AbsoluteFilePathSchema } from '@shared/types/file'
import { MIN_WINDOW_HEIGHT, SECOND_MIN_WINDOW_WIDTH } from '@shared/utils/window'

import { createRecentRouteEntryFromTab, recordGlobalSearchRecentEntry } from '../GlobalSearch/globalSearchGroups'
import GlobalSearchPopup, { preloadGlobalSearchPanel } from '../GlobalSearch/GlobalSearchPopup'
import { NotificationCenterProvider } from '../NotificationCenter'
import { ResourceViewSourceProvider } from '../ResourceViewSourceProvider'
import { MainWindowTitleBar } from './MainWindowTitleBar'
import { TabRouter } from './TabRouter'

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
  const { tabs, activeTabId, closeTab, closeTabs, updateTab, detachTab, openTab, setActiveTab } = useTabs()
  const activeTab = useMemo(() => tabs.find((tab) => tab.id === activeTabId), [activeTabId, tabs])
  const activeApp = workspaceApps.find(({ route }) => activeTab?.url.startsWith(route))
  const canCloseTab = !!activeTab
  const isSettingsTabActive = isSettingsPath(activeTab?.url)
  const previousWorkspaceTabIdRef = useRef<string | undefined>(undefined)
  if (activeTab && !isSettingsTabActive) {
    previousWorkspaceTabIdRef.current = activeTab.id
  } else if (isSettingsTabActive && !previousWorkspaceTabIdRef.current) {
    previousWorkspaceTabIdRef.current = tabs.reduce<(typeof tabs)[number] | undefined>((latest, tab) => {
      if (isSettingsPath(tab.url)) return latest
      return !latest || (tab.lastAccessTime ?? 0) > (latest.lastAccessTime ?? 0) ? tab : latest
    }, undefined)?.id
  }
  const isFullscreen = useNativeFullscreen()
  const hasLeadingWindowControls = useLeadingWindowControlsOverlay()
  const handleCloseTab = useCallback(
    (id: string) => {
      const tab = tabs.find((candidate) => candidate.id === id)
      if (isSettingsPath(tab?.url)) {
        closeTabs([id], previousWorkspaceTabIdRef.current)
        return
      }
      closeTab(id)
    },
    [closeTab, closeTabs, tabs]
  )

  const handleDetachTab = useCallback(
    (id: string) => {
      const tab = tabs.find((candidate) => candidate.id === id)
      detachTab(id, isSettingsPath(tab?.url) ? previousWorkspaceTabIdRef.current : undefined)
    },
    [detachTab, tabs]
  )

  const handleOpenGlobalSearch = useCallback(() => {
    if (isSettingsTabActive) return
    void GlobalSearchPopup.show()
  }, [isSettingsTabActive])

  const handleCloseActiveTab = useCallback(() => {
    if (!activeTabId) return
    if (isMac && tabs.length === 1) {
      void ipcApi.request('window.close')
      return
    }
    handleCloseTab(activeTabId)
  }, [activeTabId, handleCloseTab, tabs.length])

  useCommandHandler('app.search', handleOpenGlobalSearch, { allowInKeyboardLayer: true })
  useCommandHandler('tab.close', handleCloseActiveTab, { enabled: canCloseTab, allowInKeyboardLayer: true })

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

  // The compact minimum tracks the active tab's route here, at window level.
  // It must not live in the pages themselves: they sit inside <Activity>, whose
  // hide/show re-runs mount effects, so a per-page []-dep effect re-issues this
  // IPC pair on every tab switch.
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

  // Chat / agent tabs are page-titled (topic / session name + emoji), so navigation keeps them.
  const handleUrlChange = (tabId: string, url: string) => {
    const isPageTitled = isPageTitledRoute(url)
    const tab = tabs.find((candidate) => candidate.id === tabId)
    const patch = isPageTitled
      ? { url, lastAccessTime: Date.now() }
      : {
          url,
          title: getDefaultRouteTitle(url),
          icon: undefined,
          lastAccessTime: Date.now(),
          metadata: undefined
        }
    updateTab(tabId, patch)

    if (tab) {
      recordRouteVisit({ ...tab, ...patch }, Date.now())
    }
  }

  const titleBar = (
    <MainWindowTitleBar
      activeTabId={activeTabId}
      isFullscreen={isFullscreen}
      showBack={!!activeTab && !activeApp}
      closeTab={handleCloseTab}
      detachTab={handleDetachTab}
    />
  )

  const contentArea = (
    <>
      <div className="flex min-h-0 min-w-0 flex-1 px-1.5 pb-1.5">
        {!isSettingsTabActive && (
          <nav aria-label={t('title.apps')} className="flex w-11 shrink-0 flex-col items-center gap-1 pt-1 pr-1">
            {workspaceApps.map((app) => (
              <Tooltip key={app.route} content={t(app.label)} placement="right">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t(app.label)}
                  aria-current={activeApp === app ? 'page' : undefined}
                  className="size-9 rounded-xl text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
                  onClick={() => {
                    const tab = tabs.find((item) => item.url.startsWith(app.route))
                    if (tab) setActiveTab(tab.id)
                    else openTab(app.route)
                  }}>
                  <SidebarIcon icon={app.icon} active={activeApp === app} size={18} />
                </Button>
              </Tooltip>
            ))}
          </nav>
        )}
        <main
          data-ui="app.content"
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-[12px] border-[0.5px] border-border bg-background">
          <ResourceViewSourceProvider>
            {activeTab?.type === 'route' && (
              <TabRouter
                key={activeTab.id}
                tab={activeTab}
                isActive
                onUrlChange={(url) => handleUrlChange(activeTab.id, url)}
              />
            )}
          </ResourceViewSourceProvider>
        </main>
      </div>
    </>
  )

  useEffect(() => {
    if (isSettingsTabActive) document.documentElement.style.setProperty('--notification-left', '6px')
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
