import { useCallback, useEffect, useRef } from 'react'

import { useWindowInitData } from '@renderer/hooks/useWindowInitData'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { OPEN_MAIN_ROUTE_EVENT, type OpenMainRouteEvent } from '@renderer/services/mainWindowNavigation'
import { isSettingsPath, normalizeSettingsPath } from '@shared/data/types/settingsPath'
import type { MainWindowInitData } from '@shared/types/mainWindow'

import { useTabs } from './useTabs'

export function useMainWindowNavigation() {
  const { openTab, attachTab } = useTabs()
  const handleRoute = useCallback(
    (path: string) => {
      const to = path.replace(/^\/app\/code(?=\?|$)/, '/settings/local-agents')
      openTab(isSettingsPath(to) ? normalizeSettingsPath(to) : to)
    },
    [openTab]
  )

  useEffect(() => {
    const onNavigate = (event: Event) => {
      event.preventDefault()
      handleRoute((event as OpenMainRouteEvent).detail.path)
    }
    window.addEventListener(OPEN_MAIN_ROUTE_EVENT, onNavigate)
    return () => window.removeEventListener(OPEN_MAIN_ROUTE_EVENT, onNavigate)
  }, [handleRoute])
  useIpcOn('navigation.open_route_requested', ({ to }) => handleRoute(to))

  const init = useWindowInitData<MainWindowInitData>()
  const handled = useRef<number | null>(null)
  useEffect(() => {
    if (!init || handled.current === init.requestId) return
    handled.current = init.requestId
    if (init.kind === 'navigation') handleRoute(init.to)
    else if (init.kind === 'tab-attach') attachTab(init.tab)
    void ipcApi.request('navigation.ack_open_route', { requestId: init.requestId })
  }, [init, handleRoute, attachTab])

  useEffect(() => {
    void ipcApi.request('navigation.protocol_dispatch_ready')
  }, [])
}
