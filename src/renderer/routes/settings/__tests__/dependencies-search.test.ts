import { describe, expect, it } from 'vitest'

import { Route } from '../dependencies'

const validate = Route.options.validateSearch as (search: Record<string, unknown>) => Record<string, unknown>

describe('dependencies settings route validateSearch', () => {
  it('keeps a supported Doctor panel and unrelated settings search', () => {
    expect(validate({ doctor: 'report', focusId: 'support' })).toEqual({ doctor: 'report', focusId: 'support' })
  })

  it('drops an unsupported Doctor panel without removing unrelated settings search', () => {
    expect(validate({ doctor: 'unknown', focusId: 'support' })).toEqual({ focusId: 'support' })
  })
})
