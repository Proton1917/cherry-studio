import { createContext, use } from 'react'

import type { Tab } from '@shared/data/cache/cacheValueTypes'

export type OpenTabOptions = {
  title?: string
  icon?: string
  metadata?: Tab['metadata']
}

export interface TabsContextValue {
  activeTab: Tab | undefined
  openTab: (url: string, options?: OpenTabOptions) => string
  updateTab: (id: string, updates: Partial<Tab>) => void
  closeTab: (id: string) => void
  detachTab: (id: string) => void
  attachTab: (page: Tab) => void
}

export const TabsContext = createContext<TabsContextValue | null>(null)

export function useTabsContext() {
  const context = use(TabsContext)
  if (!context) throw new Error('Window navigation requires a page provider')
  return context
}

export function useOptionalTabsContext() {
  return use(TabsContext)
}
