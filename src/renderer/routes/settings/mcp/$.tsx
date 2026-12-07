import { createFileRoute, redirect } from '@tanstack/react-router'

export function redirectToMcpProvider(_providerKey?: string) {
  throw redirect({ to: '/settings/mcp/servers' })
}

export const Route = createFileRoute('/settings/mcp/$')({
  beforeLoad: ({ params }) => redirectToMcpProvider(params._splat)
})
