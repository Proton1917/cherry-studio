import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { createContext, use, useCallback, useRef, useState } from 'react'

import { DialogPortalContainerProvider, PortalContainerProvider } from '@cherrystudio/ui'
import { CommandFocusScope } from '@renderer/components/command'
import { RouteErrorFallback } from '@renderer/components/layout/RouteErrorFallback'
import { TabIdProvider } from '@renderer/components/layout/TabIdProvider'
import { routeTree } from '@renderer/routeTree.gen'
import type { AppRouter } from '@renderer/types/router'

export function createWindowRouter(url: string): AppRouter {
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultErrorComponent: RouteErrorFallback,
    defaultGcTime: 0
  })
}

export const WindowRouterContext = createContext<AppRouter | null>(null)

export function WindowPageRouter({ pageId }: { pageId: string }) {
  const router = use(WindowRouterContext)!
  const scope = useRef<HTMLDivElement>(null)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const content = useCallback((node: HTMLDivElement | null) => {
    scope.current = node
    setContainer(node)
  }, [])
  return (
    <CommandFocusScope rootRef={scope} active>
      <TabIdProvider tabId={pageId}>
        <div ref={content} className="relative flex h-full min-h-0 w-full flex-1 flex-col">
          <PortalContainerProvider container={container}>
            <DialogPortalContainerProvider container={container}>
              <RouterProvider router={router} />
            </DialogPortalContainerProvider>
          </PortalContainerProvider>
        </div>
      </TabIdProvider>
    </CommandFocusScope>
  )
}
