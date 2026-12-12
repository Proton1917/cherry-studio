import { createFileRoute } from '@tanstack/react-router'

import { redirectToMcpServers } from '../mcp.index'

export const Route = createFileRoute('/settings/mcp/$')({
  beforeLoad: redirectToMcpServers
})
