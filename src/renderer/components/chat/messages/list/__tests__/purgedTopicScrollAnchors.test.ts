import { afterEach, expect, it, vi } from 'vitest'

import { cacheService } from '@data/CacheService'

import { forgetPurgedTopicScrollAnchors } from '../useScrollPositionMemory'

vi.unmock('@data/CacheService')

const deletedAnchor = 'chat.scroll_anchor.deleted'
const retainedAnchor = 'chat.scroll_anchor.retained'

afterEach(() => {
  cacheService.delete(deletedAnchor)
  cacheService.delete(retainedAnchor)
})

it('releases the purged topic anchor while preserving other reading positions', () => {
  cacheService.set(deletedAnchor, { key: 'deleted-message', offset: 40 })
  cacheService.set(retainedAnchor, { key: 'retained-message', offset: 150 })

  forgetPurgedTopicScrollAnchors({ topicIds: ['deleted'] })

  expect(cacheService.get(deletedAnchor)).toBeUndefined()
  expect(cacheService.get(retainedAnchor)).toEqual({ key: 'retained-message', offset: 150 })
})
