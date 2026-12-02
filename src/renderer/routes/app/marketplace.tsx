import { createFileRoute, redirect } from '@tanstack/react-router'
import * as z from 'zod'

export const Route = createFileRoute('/app/marketplace')({
  validateSearch: z.object({
    mcpView: z.enum(['curated', 'sources']).optional(),
    mcpProvider: z.enum(['bailian', 'modelscope']).optional()
  }),
  beforeLoad: () => {
    throw redirect({ to: '/app/chat', replace: true })
  }
})
