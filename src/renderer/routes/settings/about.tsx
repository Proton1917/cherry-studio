import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/about')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/settings/dependencies', search, replace: true })
  }
})
