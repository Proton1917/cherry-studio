import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/app/release-notes')({
  beforeLoad: () => {
    throw redirect({ to: '/settings/general', replace: true })
  }
})
