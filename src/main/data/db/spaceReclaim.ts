import { randomUUID } from 'node:crypto'

import type Database from 'better-sqlite3'
import { and, eq } from 'drizzle-orm'

import { type Disposable, toDisposable } from '@main/core/lifecycle/event'

import { appStateTable } from './schemas/appState'
import type { DbOrTx, DbType } from './types'

const SPACE_RECLAIM_KEY = 'DbService:spaceReclaim'
const MIN_FREE_BYTES = 8 * 1024 * 1024
const LEGACY_MIN_FREE_RATIO = 0.2
const SLICE_BYTES = 1024 * 1024
const CHAT_SEARCH_MERGE_PAGES = 8
let snapshotHolds = 0

type ReclaimStep = 'done' | 'defer' | 'continue' | 'checkpoint-busy'

export function markSpaceReclaim(tx: DbOrTx): void {
  const value = randomUUID()
  tx.insert(appStateTable)
    .values({ key: SPACE_RECLAIM_KEY, value })
    .onConflictDoUpdate({ target: appStateTable.key, set: { value } })
    .run()
}

export class SpaceReclaimer {
  private generation?: string
  private mergePhase: 'start' | 'continue' | 'complete' = 'start'
  private trimStarted = false
  private finalCheckpointPending = false

  constructor(private readonly db: DbType) {}

  step(isIdle: () => boolean): ReclaimStep {
    const sqlite = this.db.$client
    if (this.finalCheckpointPending) {
      if (snapshotHolds > 0 || !isIdle()) return 'defer'
      const checkpoint = withoutLockWait(sqlite, () => truncateWal(sqlite))
      if (checkpoint !== 'done') return checkpoint
      this.finalCheckpointPending = false
    }

    this.generation ??= this.db
      .select({ value: appStateTable.value })
      .from(appStateTable)
      .where(eq(appStateTable.key, SPACE_RECLAIM_KEY))
      .get()?.value as string | undefined

    if (this.generation) {
      if (snapshotHolds > 0 || !isIdle()) return 'defer'
      if (this.mergePhase !== 'complete') {
        const merge = mergeChatSearch(sqlite, this.mergePhase === 'continue', () => true)
        this.mergePhase = merge === 'continue' ? 'continue' : 'complete'
        if (merge === 'continue') return merge
      }
    }

    const result = reclaimDatabaseSpace(sqlite, this.generation !== undefined || this.trimStarted, isIdle)
    if (result === 'continue' || result === 'checkpoint-busy') this.trimStarted = true
    if (result !== 'done' || this.generation === undefined) return result

    // 只确认本轮处理的标记，保留分批维护期间提交的删除。
    const { changes } = this.db
      .delete(appStateTable)
      .where(and(eq(appStateTable.key, SPACE_RECLAIM_KEY), eq(appStateTable.value, this.generation)))
      .run()
    this.reset()
    if (changes === 0) return 'continue'

    const checkpoint = withoutLockWait(sqlite, () => truncateWal(sqlite))
    this.finalCheckpointPending = checkpoint === 'checkpoint-busy'
    return checkpoint
  }

  reset(): void {
    this.generation = undefined
    this.mergePhase = 'start'
    this.trimStarted = false
    this.finalCheckpointPending = false
  }
}

/** 在备份与恢复使用数据库文件指纹期间暂停页回收。 */
export function pauseSpaceReclaim(): Disposable {
  snapshotHolds++
  return toDisposable(() => {
    snapshotHolds--
  })
}

export function mergeChatSearch(sqlite: Database.Database, started: boolean, isIdle: () => boolean): ReclaimStep {
  if (snapshotHolds > 0 || !isIdle()) return 'defer'

  return withoutLockWait(sqlite, () => {
    const totalChanges = sqlite.prepare<[], number>('SELECT total_changes()').pluck()
    const before = totalChanges.get() as number
    // 负值启动合并，正值延续现有合并并保留期间写入的新段。
    sqlite
      .prepare(`INSERT INTO message_fts(message_fts, rank) VALUES('merge', CAST(? AS INTEGER))`)
      .run(started ? CHAT_SEARCH_MERGE_PAGES : -CHAT_SEARCH_MERGE_PAGES)
    return (totalChanges.get() as number) - before >= 2 ? 'continue' : 'done'
  })
}

export function reclaimDatabaseSpace(sqlite: Database.Database, started: boolean, isIdle: () => boolean): ReclaimStep {
  if (snapshotHolds > 0) return 'defer'

  const pageSize = sqlite.pragma('page_size', { simple: true }) as number
  const freePages = sqlite.pragma('freelist_count', { simple: true }) as number
  const enoughFree = freePages * pageSize >= MIN_FREE_BYTES
  if (!started && !enoughFree) return 'done'
  const legacy = sqlite.pragma('auto_vacuum', { simple: true }) === 0
  const convert =
    legacy &&
    enoughFree &&
    freePages >= (sqlite.pragma('page_count', { simple: true }) as number) * LEGACY_MIN_FREE_RATIO
  if (convert && !isIdle()) return 'defer'
  if (legacy && !convert && !started) return 'done'

  return withoutLockWait(sqlite, () => {
    if (convert) {
      // 旧数据库通过一次重建创建指针映射页，供后续增量回收使用。
      sqlite.pragma('auto_vacuum = INCREMENTAL')
      sqlite.exec('VACUUM')
    } else if (!legacy && freePages > 0) {
      const slicePages = Math.min(freePages, Math.floor(SLICE_BYTES / pageSize))
      sqlite.exec(`PRAGMA incremental_vacuum(${slicePages})`)
      if (freePages > slicePages) return 'continue'
    }

    return truncateWal(sqlite)
  })
}

function truncateWal(sqlite: Database.Database): 'done' | 'checkpoint-busy' {
  const [checkpoint] = sqlite.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>
  return checkpoint.busy === 0 ? 'done' : 'checkpoint-busy'
}

function withoutLockWait<T>(sqlite: Database.Database, operation: () => T): T {
  const busyTimeout = sqlite.pragma('busy_timeout', { simple: true }) as number
  sqlite.pragma('busy_timeout = 0')
  try {
    return operation()
  } finally {
    sqlite.pragma(`busy_timeout = ${busyTimeout}`)
  }
}
