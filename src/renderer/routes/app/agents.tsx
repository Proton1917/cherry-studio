import { createFileRoute, redirect } from '@tanstack/react-router'

import { parseAgentRouteSearch } from '@renderer/pages/agents/routeSearch'

export const Route = createFileRoute('/app/agents')({
  validateSearch: (search) => parseAgentRouteSearch(search),
  beforeLoad: () => {
    throw redirect({ to: '/app/chat', replace: true })
  }
})
