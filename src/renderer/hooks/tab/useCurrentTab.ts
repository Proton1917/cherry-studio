import { createContext, use } from 'react'

import type { Tab } from '@shared/data/cache/cacheValueTypes'

import { useOptionalTabsContext } from './useTabsContext'

export const TabIdContext = createContext<string | null>(null)

export const TabRouteActiveContext = createContext<boolean>(true)

export function useCurrentTabId(): string | null {
  return use(TabIdContext)
}

export function useCurrentTab(): Tab | undefined {
  return useOptionalTabsContext()?.activeTab
}

export function useIsActiveTab(): boolean {
  const currentTabId = useCurrentTabId()
  const activeTabId = useOptionalTabsContext()?.activeTab?.id
  const isRouteActive = use(TabRouteActiveContext)
  return !!currentTabId && currentTabId === activeTabId && isRouteActive
}
