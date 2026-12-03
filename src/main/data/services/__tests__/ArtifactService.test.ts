import { setupTestDatabase, withRoot } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyMigrations } from '@data/db/applyMigrations'
import { artifactTable } from '@data/db/schemas/artifact'
import { assistantTable } from '@data/db/schemas/assistant'
import { fileEntryTable } from '@data/db/schemas/file'
import { mcpServerTable } from '@data/db/schemas/mcpServer'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { artifactService } from '@data/services/ArtifactService'
import { topicService } from '@data/services/TopicService'
import { ArtifactBackfillService, backfillPastOutputs } from '@main/services/ArtifactBackfillService'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

const NOW = Date.UTC(2026, 10, 13, 12)
const DAY = 24 * 60 * 60 * 1000

describe('ArtifactService', () => {
  const dbh = setupTestDatabase()

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('defers the startup backfill until all database write holds are released', async () => {
    vi.useFakeTimers()
    const service = new ArtifactBackfillService()
    try {
      const firstHold = service.pause()
      const secondHold = service.pause()
      await service._doAllReady()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(await service.drainInFlight({ timeoutMs: 100 })).toEqual({ settled: true })
      expect(artifactService.hasBackfilledPastOutputs()).toBe(false)

      firstHold.dispose()
      firstHold.dispose()
      expect(artifactService.hasBackfilledPastOutputs()).toBe(false)

      secondHold.dispose()
      expect(await service.drainInFlight({ timeoutMs: 100 })).toEqual({ settled: true })
      expect(artifactService.hasBackfilledPastOutputs()).toBe(true)
    } finally {
      await service._doStop()
      vi.useRealTimers()
    }
  })

  describe('Assistant outputs', () => {
    const IMAGE_1 = '019606a0-0000-7000-8000-000000000001'
    const IMAGE_2 = '019606a0-0000-7000-8000-000000000002'

    function seed() {
      for (const id of ['writer', 'coder']) {
        dbh.db
          .insert(assistantTable)
          .values({ id, name: id, emoji: '🌟', settings: DEFAULT_ASSISTANT_SETTINGS, orderKey: id })
          .run()
      }
      const topic = (id: string, orderKey: string, assistantId: string | null, deletedAt?: number) =>
        dbh.db
          .insert(topicTable)
          .values({ id, name: `Topic ${id}`, assistantId, orderKey, deletedAt })
          .run()
      topic('t-1', 'a0', 'writer')
      topic('t-deleted', 'a1', 'writer', NOW)
      topic('t-orphan', 'a2', null)
      for (const [id, name] of [
        [IMAGE_1, 'cover'],
        [IMAGE_2, 'banner']
      ]) {
        dbh.db
          .insert(fileEntryTable)
          .values({ id, origin: 'internal', name, ext: 'png', size: 2048, createdAt: NOW, updatedAt: NOW })
          .run()
      }
    }

    it("lists the images generated in the Assistant's live topics as media of that topic", () => {
      seed()
      vi.spyOn(Date, 'now').mockReturnValue(NOW)
      artifactService.recordTopicFiles('t-1', [IMAGE_1])
      artifactService.recordTopicFiles('t-deleted', [IMAGE_2])

      const list = artifactService.list('writer')

      expect(list.items).toEqual([
        {
          id: expect.any(String),
          sourceId: 't-1',
          sourceName: 'Topic t-1',
          path: undefined,
          fileEntryId: IMAGE_1,
          title: 'cover.png',
          kind: 'media',
          size: 2048,
          reportedAt: new Date(NOW).toISOString()
        }
      ])
      expect(list.counts).toEqual({ all: 1, page: 0, media: 1, file: 0 })
      expect(artifactService.list('coder').counts.all).toBe(0)
    })

    it('skips topics that are not stored or have no Assistant, and files that do not exist', () => {
      seed()
      artifactService.recordTopicFiles('temporary-topic', [IMAGE_1])
      artifactService.recordTopicFiles('t-orphan', [IMAGE_1])
      artifactService.recordTopicFiles('t-1', ['019606a0-0000-7000-8000-0000000000ff'])

      expect(artifactService.list('writer').counts.all).toBe(0)
    })

    it('keeps the same image with the moved topic after its previous Assistant is deleted', () => {
      seed()
      artifactService.recordTopicFiles('t-1', [IMAGE_1])
      const [indexedImage] = artifactService.list('writer').items

      topicService.move('t-1', { assistantId: 'coder', order: { position: 'last' } })

      expect(artifactService.list('writer').items).toEqual([])
      expect(artifactService.list('coder').items).toEqual([indexedImage])

      dbh.db.delete(assistantTable).where(eq(assistantTable.id, 'writer')).run()
      expect(artifactService.list('coder').items).toEqual([indexedImage])
    })

    it('keeps the indexed image across detaching and reassigning its topic', () => {
      seed()
      artifactService.recordTopicFiles('t-1', [IMAGE_1])
      const [indexedImage] = artifactService.list('writer').items

      topicService.update('t-1', { assistantId: null })
      expect(artifactService.list('writer').items).toEqual([])
      dbh.db.delete(assistantTable).where(eq(assistantTable.id, 'writer')).run()

      topicService.update('t-1', { assistantId: 'coder' })
      expect(artifactService.list('coder').items).toEqual([indexedImage])
    })

    it('drops the output when its file is deleted', () => {
      seed()
      artifactService.recordTopicFiles('t-1', [IMAGE_1, IMAGE_2])
      dbh.sqlite.prepare('DELETE FROM file_entry WHERE id = ?').run(IMAGE_1)

      expect(artifactService.list('writer').items.map((item) => item.fileEntryId)).toEqual([IMAGE_2])
    })

    it('hides a trashed image from both the list and the count until the image is restored', () => {
      seed()
      artifactService.recordTopicFiles('t-1', [IMAGE_1, IMAGE_2])
      dbh.db.update(fileEntryTable).set({ deletedAt: NOW }).where(eq(fileEntryTable.id, IMAGE_1)).run()

      const owner = 'writer'
      const trashed = artifactService.list(owner, { kind: 'media' })
      expect(trashed.items.map((item) => item.fileEntryId)).toEqual([IMAGE_2])
      expect(trashed.counts.media).toBe(1)
      expect(trashed.counts.all).toBe(1)

      dbh.db.update(fileEntryTable).set({ deletedAt: null }).where(eq(fileEntryTable.id, IMAGE_1)).run()
      const restored = artifactService.list(owner)
      expect(restored.items.some((item) => item.fileEntryId === IMAGE_1)).toBe(true)
      expect(restored.counts.media).toBe(2)
    })

    it('lists the images generated in past topics, once, at the time of their message', async () => {
      seed()
      const generated = (output: unknown, state = 'output-available') => ({
        type: 'dynamic-tool',
        toolName: 'generate_image',
        toolCallId: 'image',
        state,
        input: { prompt: 'a cover' },
        output
      })
      const message = (id: string, topicId: string, createdAt: number, parts: unknown[]) => ({
        id,
        parentId: null,
        topicId,
        role: 'assistant',
        data: { parts: parts as never },
        status: 'success',
        createdAt,
        updatedAt: createdAt
      })
      dbh.db
        .insert(messageTable)
        .values(
          withRoot('t-1', [
            message('m-1', 't-1', NOW - DAY, [
              generated([
                { id: IMAGE_1, name: 'cover.png' },
                { id: '019606a0-0000-7000-8000-0000000000ff', name: 'gone.png' }
              ])
            ]),
            message('m-2', 't-1', NOW, [
              generated({ content: [{ id: IMAGE_2, name: 'banner.png' }] }),
              generated([{ id: 'x' }], 'output-error')
            ])
          ])
        )
        .run()
      dbh.db
        .insert(messageTable)
        .values(
          withRoot('t-deleted', [message('m-3', 't-deleted', NOW, [generated([{ id: IMAGE_1, name: 'cover.png' }])])])
        )
        .run()
      vi.spyOn(Date, 'now').mockReturnValue(NOW + DAY)
      artifactService.recordTopicFiles('t-1', [IMAGE_2])
      vi.restoreAllMocks()

      await backfillPastOutputs()
      await backfillPastOutputs()

      expect(
        artifactService.list('writer').items.map(({ fileEntryId, reportedAt }) => ({ fileEntryId, reportedAt }))
      ).toEqual([
        { fileEntryId: IMAGE_2, reportedAt: new Date(NOW + DAY).toISOString() },
        { fileEntryId: IMAGE_1, reportedAt: new Date(NOW - DAY).toISOString() }
      ])
      expect(artifactService.list('writer').items.some((row) => row.sourceId === 't-deleted')).toBe(false)
      dbh.db.update(topicTable).set({ deletedAt: null }).where(eq(topicTable.id, 't-deleted')).run()
      expect(artifactService.list('writer').items.some((row) => row.sourceId === 't-deleted')).toBe(true)
    })
  })
})

describe('artifact migrate-forward from 2.2.3', () => {
  const dbh = setupTestDatabase({ beforeMigration: '0042_agent_history_artifacts_and_mcp' })

  it('adds artifact storage and skill permissions while preserving existing rows', () => {
    dbh.db.insert(topicTable).values({ id: 'existing', name: 'Existing topic', orderKey: 'a0' }).run()
    dbh.sqlite
      .prepare('INSERT INTO mcp_server (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run('existing-server', 'Existing MCP server', NOW, NOW)

    applyMigrations(dbh.db, 'migrations/sqlite-drizzle')

    expect(dbh.db.select().from(topicTable).where(eq(topicTable.id, 'existing')).get()?.name).toBe('Existing topic')
    expect(dbh.db.select().from(artifactTable).all()).toEqual([])
    expect(() =>
      dbh.sqlite
        .prepare('INSERT INTO artifact (id, topic_id, path, title, reported_at) VALUES (?, ?, ?, ?, ?)')
        .run('invalid', 'existing', 'a.md', 'Invalid', NOW)
    ).toThrow(/CHECK constraint failed/)
    expect(dbh.db.select().from(mcpServerTable).where(eq(mcpServerTable.id, 'existing-server')).get()).toMatchObject({
      name: 'Existing MCP server',
      skillPermissions: null
    })
    expect(dbh.sqlite.pragma('foreign_key_check')).toEqual([])
  })
})
