import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { setupTestDatabase, withRoot } from '@test-helpers/db'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { describe, expect, it } from 'vitest'

import { messageTable } from '../schemas/message'
import { topicTable } from '../schemas/topic'
import {
  markSpaceReclaim,
  mergeChatSearch,
  pauseSpaceReclaim,
  reclaimDatabaseSpace,
  SpaceReclaimer
} from '../spaceReclaim'
import { registerSqliteFunctions } from '../sqliteFunctions'
import type { DbType } from '../types'

const MiB = 1024 * 1024

describe('SQLite space reclamation', () => {
  const dbh = setupTestDatabase()

  function addTopic(id: string, outputBytes: number): void {
    dbh.db
      .insert(topicTable)
      .values({ id, activeNodeId: `${id}-message`, orderKey: 'a0' })
      .run()
    dbh.db
      .insert(messageTable)
      .values(
        withRoot(id, [
          {
            id: `${id}-message`,
            parentId: null,
            topicId: id,
            role: 'assistant',
            data: {
              parts: [
                { type: 'text', text: id },
                {
                  type: 'dynamic-tool',
                  toolName: 'capture',
                  toolCallId: id,
                  state: 'output-available',
                  input: {},
                  output: 'x'.repeat(outputBytes)
                }
              ]
            },
            status: 'success',
            createdAt: 10,
            updatedAt: 10
          }
        ])
      )
      .run()
  }

  function deleteTopic(id: string): void {
    dbh.db.delete(topicTable).where(eq(topicTable.id, id)).run()
  }

  it('returns disk pages after legacy and incremental permanent deletes and preserves search', () => {
    const { sqlite } = dbh
    sqlite.pragma('journal_mode = WAL')
    addTopic('legacy', 12 * MiB)
    addTopic('survivor', MiB)
    sqlite.pragma('wal_checkpoint(TRUNCATE)')
    const legacyBefore = statSync(sqlite.name)
    deleteTopic('legacy')

    expect(reclaimDatabaseSpace(sqlite, false, () => false)).toBe('defer')
    expect(statSync(sqlite.name).size).toBe(legacyBefore.size)
    const backupHold = pauseSpaceReclaim()
    try {
      expect(reclaimDatabaseSpace(sqlite, false, () => true)).toBe('defer')
      expect(statSync(sqlite.name).size).toBe(legacyBefore.size)
    } finally {
      backupHold.dispose()
    }
    const legacyStarted = performance.now()
    expect(reclaimDatabaseSpace(sqlite, false, () => true)).toBe('done')
    const legacyMs = performance.now() - legacyStarted
    const legacyAfter = statSync(sqlite.name)
    expect(legacyBefore.size - legacyAfter.size).toBeGreaterThan(10 * MiB)
    expect(sqlite.pragma('auto_vacuum', { simple: true })).toBe(2)

    addTopic('small', MiB)
    sqlite.pragma('wal_checkpoint(TRUNCATE)')
    const smallBefore = statSync(sqlite.name).size
    deleteTopic('small')
    expect(reclaimDatabaseSpace(sqlite, false, () => false)).toBe('done')
    expect(statSync(sqlite.name).size).toBe(smallBefore)

    addTopic('incremental', 12 * MiB)
    sqlite.pragma('wal_checkpoint(TRUNCATE)')
    const incrementalBefore = statSync(sqlite.name)
    deleteTopic('incremental')
    const freePages = () => sqlite.pragma('freelist_count', { simple: true }) as number
    const incrementalFreePages = freePages()
    const slices: Array<{ ms: number; freePages: number }> = []
    let result: ReturnType<typeof reclaimDatabaseSpace>
    do {
      const sliceStarted = performance.now()
      result = reclaimDatabaseSpace(sqlite, slices.length > 0, () => false)
      slices.push({ ms: performance.now() - sliceStarted, freePages: freePages() })
    } while (result === 'continue' && slices.length < 40)
    const incrementalAfter = statSync(sqlite.name)
    expect(result, JSON.stringify({ incrementalFreePages, slices })).toBe('done')
    expect(slices.length).toBeGreaterThan(1)
    expect(incrementalBefore.size - incrementalAfter.size).toBeGreaterThan(10 * MiB)
    expect(statSync(`${sqlite.name}-wal`).size).toBe(0)
    expect(dbh.db.select({ id: topicTable.id }).from(topicTable).all()).toEqual([{ id: 'survivor' }])
    expect(
      sqlite
        .prepare(
          `SELECT message.id FROM message_fts JOIN message ON message.fts_rowid = message_fts.rowid
           WHERE message_fts MATCH ?`
        )
        .all('survivor')
    ).toEqual([{ id: 'survivor-message' }])

    const storage = ({ size, blocks }: { size: number; blocks: number }) => ({ size, allocated: blocks * 512 })
    process.stdout.write(
      `${JSON.stringify({
        legacy: { before: storage(legacyBefore), after: storage(legacyAfter), ms: legacyMs },
        incremental: { before: storage(incrementalBefore), after: storage(incrementalAfter), slices }
      })}\n`
    )
  })
})

describe('Chat search segment reclamation', () => {
  const dbh = setupTestDatabase()

  function addChat(db: DbType, id: string, seed: number): void {
    let state = seed
    const text = Array.from({ length: 740 }, () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return String.fromCharCode(0x4e00 + (state % 1000))
    }).join('')
    db.insert(topicTable)
      .values({ id, activeNodeId: `${id}-reply`, orderKey: 'a0' })
      .run()
    const message = { parentId: null, topicId: id, status: 'success', createdAt: 10, updatedAt: 10 }
    const [root, question, reply] = withRoot(id, [
      { ...message, id: `${id}-question`, role: 'user', data: { parts: [{ type: 'text', text: '请概括这段文字' }] } },
      { ...message, id: `${id}-reply`, role: 'assistant', data: { parts: [{ type: 'text', text: `${id} ${text}` }] } }
    ])
    for (const row of [root, question, reply]) db.insert(messageTable).values(row).run()
  }

  it('reclaims deleted text between natural merges and keeps surviving text searchable', () => {
    const { sqlite } = dbh
    sqlite.pragma('auto_vacuum = INCREMENTAL')
    sqlite.exec('VACUUM')
    sqlite.pragma('journal_mode = WAL')

    const match = sqlite
      .prepare<
        [string],
        string
      >(`SELECT message.id FROM message_fts JOIN message ON message.fts_rowid = message_fts.rowid
                                 WHERE message_fts MATCH ?`)
      .pluck()
    const indexBytes = sqlite.prepare<[], number>('SELECT sum(length(block)) FROM message_fts_data').pluck()

    addChat(dbh.db, 'retainedqueryword', 3)
    sqlite.pragma('wal_checkpoint(TRUNCATE)')
    const baseline = statSync(sqlite.name).size
    const measurements: Array<{ bytes: number; maxStepMs: number }> = []
    for (let cycle = 0; cycle < 4; cycle++) {
      const id = `erasedqueryword${cycle}`
      addChat(dbh.db, id, 40 + cycle)
      expect(match.all(id)).toEqual([`${id}-reply`])
      dbh.db.delete(topicTable).where(eq(topicTable.id, id)).run()
      const beforeMerge = indexBytes.get() as number
      if (cycle === 0) expect(mergeChatSearch(sqlite, false, () => false)).toBe('defer')

      let result: ReturnType<typeof mergeChatSearch>
      const steps: number[] = []
      do {
        const start = performance.now()
        result = mergeChatSearch(sqlite, steps.length > 0, () => true)
        steps.push(performance.now() - start)
      } while (result === 'continue' && steps.length < 8)
      expect(result).toBe('done')
      expect(indexBytes.get()).toBeLessThan(beforeMerge - 4096)

      expect(reclaimDatabaseSpace(sqlite, true, () => true)).toBe('done')
      const bytes = statSync(sqlite.name).size
      expect(bytes).toBeLessThanOrEqual(baseline)
      expect(statSync(`${sqlite.name}-wal`).size).toBe(0)
      expect(match.all(id)).toEqual([])
      expect(match.all('retainedqueryword')).toEqual(['retainedqueryword-reply'])
      measurements.push({ bytes, maxStepMs: Math.max(...steps) })
    }
    sqlite.exec(`INSERT INTO message_fts(message_fts, rank) VALUES('integrity-check', 1)`)
    process.stdout.write(`${JSON.stringify({ baseline, measurements })}\n`)
  })

  it('resumes a committed purge after reopening and preserves a newer purge during the merge', async () => {
    const filename = join(dirname(dbh.sqlite.name), 'resume-reclaim.db')
    await dbh.sqlite.backup(filename)

    const purge = (db: DbType, id: string) => {
      db.transaction((tx) => {
        tx.delete(topicTable).where(eq(topicTable.id, id)).run()
        markSpaceReclaim(tx)
      })
    }
    const finish = (reclaimer: SpaceReclaimer) => {
      for (let count = 0; count < 20; count++) {
        const result = reclaimer.step(() => true)
        if (result !== 'continue') return result
      }
      return 'continue'
    }

    const beforeRestart = new Database(filename)
    let baseline: number
    try {
      registerSqliteFunctions(beforeRestart)
      beforeRestart.pragma('auto_vacuum = INCREMENTAL')
      beforeRestart.exec(`VACUUM; INSERT INTO message_fts(message_fts) VALUES('rebuild')`)
      beforeRestart.pragma('journal_mode = WAL')
      beforeRestart.pragma('foreign_keys = ON')
      const db = drizzle({ client: beforeRestart, casing: 'snake_case' })
      addChat(db, 'retainedqueryword', 3)
      beforeRestart.pragma('wal_checkpoint(TRUNCATE)')
      baseline = statSync(filename).size
      addChat(db, 'deletedbeforerestart', 44)
      purge(db, 'deletedbeforerestart')
    } finally {
      beforeRestart.close()
    }
    const beforeReclaim = statSync(filename).size
    expect(beforeReclaim).toBeGreaterThan(baseline)

    const reopened = new Database(filename)
    try {
      registerSqliteFunctions(reopened)
      reopened.pragma('foreign_keys = ON')
      const db = drizzle({ client: reopened, casing: 'snake_case' })
      const reclaimer = new SpaceReclaimer(db)
      const mark = reopened
        .prepare<[], string>(`SELECT value FROM app_state WHERE key = 'DbService:spaceReclaim'`)
        .pluck()
      expect(mark.get()).toBeDefined()
      expect(reclaimer.step(() => false)).toBe('defer')
      expect(statSync(filename).size).toBe(beforeReclaim)
      expect(finish(reclaimer)).toBe('done')
      expect(mark.get()).toBeUndefined()
      expect(statSync(filename).size).toBeLessThanOrEqual(baseline)
      expect(statSync(`${filename}-wal`).size).toBe(0)

      addChat(db, 'deletedmidmerge', 45)
      purge(db, 'deletedmidmerge')
      const first = mark.get()
      expect(reclaimer.step(() => true)).toBe('continue')
      reopened.transaction(() => addChat(db, 'deletedlater', 46))()
      purge(db, 'deletedlater')
      const newer = mark.get()
      expect(newer).toBeDefined()
      expect(newer).not.toBe(first)
      expect(reclaimer.step(() => true)).toBe('continue')
      expect(mark.get()).toBe(newer)
      expect(finish(reclaimer)).toBe('done')
      expect(mark.get()).toBeUndefined()
      expect(statSync(filename).size).toBeLessThanOrEqual(baseline)
      const matched = reopened
        .prepare(`SELECT message.id FROM message_fts JOIN message ON message.fts_rowid = message_fts.rowid
                  WHERE message_fts MATCH 'retainedqueryword OR deletedbeforerestart OR deletedmidmerge OR deletedlater'`)
        .pluck()
        .all()
      expect(matched).toEqual(['retainedqueryword-reply'])
    } finally {
      reopened.close()
    }
  })
})
