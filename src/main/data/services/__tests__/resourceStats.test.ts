import { setupTestDatabase } from '@test-helpers/db'
import { describe, expect, it } from 'vitest'

import { aiUsageRecordTable } from '@data/db/schemas/aiUsageRecord'
import { assistantTable } from '@data/db/schemas/assistant'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { assistantDataService } from '@data/services/AssistantService'
import { ErrorCode } from '@shared/data/api/errors'
import type { AiUsageRecordSourceType } from '@shared/data/types/aiUsageRecord'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 13, 12)

let usageSequence = 0
const usageRow = (sourceType: AiUsageRecordSourceType, sourceId: string, totalTokens: number, createdAt: number) => ({
  requestId: `usage-${++usageSequence}`,
  recordKind: 'invocation' as const,
  requestCount: 1,
  providerId: 'provider-1',
  modelId: 'model-1',
  modality: 'language' as const,
  apiKeyAttribution: 'unknown' as const,
  sourceType,
  sourceId,
  sourceName: sourceId,
  totalTokens,
  createdAt
})

describe('Assistant stats', () => {
  const dbh = setupTestDatabase()

  function seedAssistant(id: string) {
    dbh.db
      .insert(assistantTable)
      .values({ id, name: id, emoji: '🌟', settings: DEFAULT_ASSISTANT_SETTINGS, orderKey: id })
      .run()
  }

  function seedTopic(id: string, assistantId: string, lastActivityAt: number, messages: number, deletedAt?: number) {
    dbh.db
      .insert(topicTable)
      .values({ id, name: `Topic ${id}`, assistantId, orderKey: id, lastActivityAt, deletedAt })
      .run()
    let parentId = `${id}-root`
    dbh.db
      .insert(messageTable)
      .values({ id: parentId, topicId: id, role: 'root', data: { parts: [] }, status: 'success' })
      .run()
    for (let index = 0; index < messages; index++) {
      const messageId = `${id}-m${index}`
      dbh.db
        .insert(messageTable)
        .values({
          id: messageId,
          parentId,
          topicId: id,
          role: index % 2 ? 'assistant' : 'user',
          data: { parts: [{ type: 'text', text: `message ${index}` }] },
          status: 'success'
        })
        .run()
      parentId = messageId
    }
  }

  it('counts only the live topics and messages of that Assistant and its own recent tokens', () => {
    seedAssistant('writer')
    seedAssistant('coder')
    seedTopic('w-1', 'writer', NOW - 3 * DAY, 4)
    seedTopic('w-2', 'writer', NOW - DAY, 2)
    seedTopic('w-deleted', 'writer', NOW, 5, NOW)
    seedTopic('c-1', 'coder', NOW, 7)
    dbh.db
      .insert(aiUsageRecordTable)
      .values([
        usageRow('assistant', 'writer', 1000, NOW - DAY),
        usageRow('assistant', 'writer', 500, NOW - 6 * DAY),
        // Outside the rolling 7-day window.
        usageRow('assistant', 'writer', 9000, NOW - 8 * DAY),
        // Another Assistant, and an Agent sharing the id: neither is this Assistant's usage.
        usageRow('assistant', 'coder', 7000, NOW - DAY),
        usageRow('agent', 'writer', 3000, NOW - DAY)
      ])
      .run()

    const stats = assistantDataService.getStats('writer', NOW)

    expect(stats.topicCount).toBe(2)
    expect(stats.messageCount).toBe(6)
    expect(stats.recentTokens).toBe(1500)
    expect(stats.recentTopics.map(({ id, messageCount }) => ({ id, messageCount }))).toEqual([
      { id: 'w-2', messageCount: 2 },
      { id: 'w-1', messageCount: 4 }
    ])
  })

  it('lists at most the 5 most recently active topics', () => {
    seedAssistant('writer')
    for (let day = 1; day <= 7; day++) seedTopic(`t-${day}`, 'writer', NOW - day * DAY, 0)

    const { topicCount, recentTopics } = assistantDataService.getStats('writer', NOW)

    expect(topicCount).toBe(7)
    expect(recentTopics.map((topic) => topic.id)).toEqual(['t-1', 't-2', 't-3', 't-4', 't-5'])
    expect(recentTopics[0].lastActivityAt).toBe(new Date(NOW - DAY).toISOString())
  })

  it('reports an empty Assistant as zeros', () => {
    seedAssistant('fresh')

    expect(assistantDataService.getStats('fresh', NOW)).toEqual({
      topicCount: 0,
      messageCount: 0,
      recentTokens: 0,
      recentTopics: []
    })
  })

  it('rejects an unknown Assistant', () => {
    expect(() => assistantDataService.getStats('missing', NOW)).toThrow(
      expect.objectContaining({ code: ErrorCode.NOT_FOUND })
    )
  })
})
