import { useEffect } from 'react'

import { loggerService } from '@logger'
import { clearConversationLocate, requestConversationLocate } from '@renderer/hooks/useConversationLocateRequest'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { getConversationSidebarApp } from '@renderer/utils/conversationNavigation'
import { tabBelongsToApp } from '@renderer/utils/sidebar'

import type { TabsContextValue } from './useTabsContext'

const logger = loggerService.withContext('useConversationNavigationOwner')

function reportOwnership(requestId: string, ownsTarget: boolean): void {
  void ipcApi
    .request('navigation.report_conversation_ownership', { requestId, ownsTarget })
    .catch((error) => logger.warn('Failed to report conversation ownership', { requestId, err: error }))
}

export function useConversationNavigationOwner({
  activeTab,
  openTab
}: Pick<TabsContextValue, 'activeTab' | 'openTab'>): void {
  useIpcOn('navigation.conversation_ownership_requested', ({ requestId, target }) => {
    const app = getConversationSidebarApp(target)
    const owns =
      !!activeTab &&
      !!app?.conversationRoute &&
      tabBelongsToApp(app, activeTab.url) &&
      app.conversationRoute.keyFromUrl(activeTab.url) === target.conversationId
    reportOwnership(requestId, owns)
  })

  useIpcOn('navigation.conversation_focus_or_open_requested', ({ requestId, target, title, messageId }) => {
    const route = getConversationSidebarApp(target)?.conversationRoute
    if (!route) return reportOwnership(requestId, false)
    const id = openTab(route.urlForKey(target.conversationId), { title })
    if (messageId !== undefined) requestConversationLocate(id, target.conversationId, messageId)
    reportOwnership(requestId, true)
  })

  const id = activeTab?.id
  useEffect(
    () => () => {
      if (id) clearConversationLocate(id)
    },
    [id]
  )
}
