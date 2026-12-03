import { isRedirect } from '@tanstack/react-router'
import { expect, it } from 'vitest'

import { Route } from '../app/code'

const beforeLoad = Route.options.beforeLoad as (context: { search: { id?: string; tool?: string } }) => void

it.each([{ id: 'cursor' }, { tool: 'openai-codex' }])('redirects old CodeMate links to chat: %j', (search) => {
  let result: unknown
  try {
    beforeLoad({ search })
  } catch (error) {
    result = error
  }
  expect(isRedirect(result)).toBe(true)
  expect(result).toMatchObject({ options: { to: '/app/chat', replace: true } })
})
