import { isEqual } from 'es-toolkit/compat'
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react'

import { loggerService } from '@logger'
import { type OpenTabOptions, TabsContext, useConversationNavigationOwner } from '@renderer/hooks/tab'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { parseAppRouteUrl } from '@renderer/utils/appRouteUrl'
import { getDefaultRouteTitle } from '@renderer/utils/routeTitle'
import type { Tab } from '@shared/data/cache/cacheValueTypes'
import { isSettingsPath } from '@shared/data/types/settingsPath'

import { createWindowRouter, WindowRouterContext } from './WindowPageRouter'

const logger = loggerService.withContext('WindowPageProvider')
const HOME: Tab = { id: 'home', url: '/app/chat', title: '', type: 'route' }
const PRIMARY_SECTIONS = new Set(['/app/chat', '/app/translate', '/app/paintings', '/app/knowledge'])

function section(url: string) {
  return isSettingsPath(url) ? '/settings' : parseAppRouteUrl(url)?.pathname
}

function isPrimarySectionUrl(url: string): boolean {
  const sec = section(url)
  return sec !== undefined && PRIMARY_SECTIONS.has(sec)
}

export function WindowPageProvider({ children, detached = false }: { children: ReactNode; detached?: boolean }) {
  const [router] = useState(() => createWindowRouter(HOME.url))
  const [activeTab, setPage] = useState<Tab | undefined>(detached ? undefined : HOME)
  const current = useRef(activeTab)
  const returnTo = useRef<Tab | undefined>(undefined)

  const display = useCallback((page: Tab) => {
    current.current = page
    setPage(page)
  }, [])

  const navigate = useCallback(
    (page: Tab) => {
      display(page)
      if (router.history.location.href !== page.url) router.history.replace(page.url)
    },
    [display, router]
  )

  const openTab = useCallback(
    (url: string, options: OpenTabOptions = {}) => {
      const previous = current.current
      const id = previous?.id ?? HOME.id
      if (previous?.url !== url) {
        if (
          previous &&
          section(previous.url) !== section(url) &&
          (isPrimarySectionUrl(previous.url) || !returnTo.current)
        ) {
          returnTo.current = previous
        }
        navigate({
          id,
          type: 'route',
          url,
          lastAccessTime: Date.now(),
          title: options.title ?? getDefaultRouteTitle(url),
          icon: options.icon,
          metadata: options.metadata
        })
      }
      return id
    },
    [navigate]
  )

  useLayoutEffect(
    () =>
      router.subscribe('onResolved', ({ toLocation }) => {
        const page = current.current
        if (!page || page.url === toLocation.href || router.history.location.href !== toLocation.href) return
        const changedSection = section(page.url) !== section(toLocation.href)
        if (changedSection && (isPrimarySectionUrl(page.url) || !returnTo.current)) returnTo.current = page
        display(
          changedSection
            ? {
                id: page.id,
                type: 'route',
                url: toLocation.href,
                lastAccessTime: Date.now(),
                title: getDefaultRouteTitle(toLocation.href)
              }
            : { ...page, url: toLocation.href, lastAccessTime: Date.now() }
        )
      }),
    [display, router]
  )

  const updateTab = useCallback(
    (id: string, updates: Partial<Tab>) => {
      const page = current.current
      if (!page || page.id !== id) return
      const next = { ...page, ...updates }
      if (isEqual(next, page)) return
      if (next.url !== page.url) navigate(next)
      else display(next)
    },
    [display, navigate]
  )

  const closeTab = useCallback(
    (id: string) => {
      if (current.current?.id !== id) return
      if (detached) {
        void ipcApi.request('window.close')
        return
      }
      const target = returnTo.current ?? HOME
      returnTo.current = undefined
      navigate(target)
    },
    [detached, navigate]
  )

  const attachTab = useCallback(
    (page: Tab) => {
      if (!detached) returnTo.current = current.current
      navigate({
        id: detached ? page.id : HOME.id,
        type: 'route',
        url: page.url,
        title: page.title,
        icon: page.icon,
        metadata: page.metadata
      })
    },
    [detached, navigate]
  )

  const detachTab = useCallback(
    (id: string) => {
      const page = current.current
      if (!page || page.id !== id) return
      void ipcApi
        .request('tab.detach', { ...page, id: crypto.randomUUID() })
        .then(() => {
          if (current.current?.url === page.url) closeTab(id)
        })
        .catch((error) => logger.error('Failed to open a separate window', error))
    },
    [closeTab]
  )

  useIpcOn('tab.attached', attachTab)
  useConversationNavigationOwner({ activeTab, openTab })

  return (
    <WindowRouterContext value={router}>
      <TabsContext value={{ activeTab, openTab, updateTab, closeTab, detachTab, attachTab }}>{children}</TabsContext>
    </WindowRouterContext>
  )
}
