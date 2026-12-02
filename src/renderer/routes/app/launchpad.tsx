import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/app/launchpad')({
  beforeLoad: () => {
    throw redirect({ to: '/app/chat', replace: true })
  }
})
