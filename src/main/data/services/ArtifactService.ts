import { and, count, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import { appStateTable } from '@data/db/schemas/appState'
import { artifactTable } from '@data/db/schemas/artifact'
import { fileEntryTable } from '@data/db/schemas/file'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import type { DbOrTx } from '@data/db/types'
import { GENERATE_IMAGE_TOOL_NAME, generateImageOutputItemSchema } from '@shared/ai/builtinTools'
import {
  ARTIFACT_LIST_LIMIT,
  type ArtifactKind,
  type ArtifactList,
  type ListArtifactsQuery
} from '@shared/data/api/schemas/artifacts'
import { FILE_TYPE } from '@shared/types/file'
import { fileTypeMap } from '@shared/utils/file'

import { timestampToISO } from './utils/rowMappers'

interface PastAssistantImage {
  fileEntryId: string
  topicId: string
  reportedAt: number
}

const BACKFILL_KEY = 'artifact:past-outputs:v2'
const PAGE_EXTENSIONS = ['html', 'htm', 'md', 'markdown', 'mdx']
const MEDIA_TYPES = new Set<string>([FILE_TYPE.IMAGE, FILE_TYPE.AUDIO, FILE_TYPE.VIDEO])
const MEDIA_EXTENSIONS = [
  ...Object.entries(fileTypeMap)
    .filter(([, type]) => MEDIA_TYPES.has(type))
    .map(([extension]) => extension),
  'avif',
  'ico',
  'svg'
]

function getArtifactKind(fileName: SQL): SQL<ArtifactKind> {
  const lowerName = sql`lower(${fileName})`
  const matchesExtension = (extensions: readonly string[]) =>
    sql.join(
      extensions.map((extension) => sql`${lowerName} GLOB ${`*[^/\\].${extension}`}`),
      sql` OR `
    )
  return sql<ArtifactKind>`CASE
    WHEN ${matchesExtension(PAGE_EXTENSIONS)} THEN 'page'
    WHEN ${matchesExtension(MEDIA_EXTENSIONS)} THEN 'media'
    ELSE 'file'
  END`
}

type StoredToolCall = { input?: unknown; output?: unknown }

/** The successful calls of a tool in a stored message's parts; malformed parts are skipped. */
function successfulToolCalls(data: unknown, isTool: (name: string) => boolean): StoredToolCall[] {
  const parts = (data as { parts?: unknown } | null)?.parts
  if (!Array.isArray(parts)) return []
  return parts.filter((part) => {
    const type = part?.type
    if (typeof type !== 'string' || part.state !== 'output-available') return false
    const name = type === 'dynamic-tool' ? part.toolName : type.startsWith('tool-') ? type.slice(5) : undefined
    return typeof name === 'string' && isTool(name)
  })
}

export class ArtifactService {
  private get db() {
    return application.get('DbService').getDb()
  }

  /**
   * Index files generated in an Assistant topic, owned by that topic. Topics that are not
   * stored (temporary chats) or have no Assistant, and files that no longer exist, are skipped.
   */
  recordTopicFiles(topicId: string, fileEntryIds: readonly string[]): void {
    if (!fileEntryIds.length) return
    const reportedAt = Date.now()
    const assistantId = application.get('DbService').withWriteTx((tx) => {
      const topic = tx
        .select({ assistantId: topicTable.assistantId })
        .from(topicTable)
        .where(eq(topicTable.id, topicId))
        .get()
      if (!topic?.assistantId) return null
      const files = tx
        .select({
          id: fileEntryTable.id,
          name: fileEntryTable.name,
          ext: fileEntryTable.ext,
          size: fileEntryTable.size
        })
        .from(fileEntryTable)
        .where(inArray(fileEntryTable.id, [...fileEntryIds]))
        .all()
      if (!files.length) return null
      tx.insert(artifactTable)
        .values(
          files.map((file) => {
            const title = file.ext ? `${file.name}.${file.ext}` : file.name
            return { topicId, reportedAt, fileEntryId: file.id, title, size: file.size }
          })
        )
        .run()
      return topic.assistantId
    })
    if (assistantId)
      notifyDataApiDataChange([
        { endpoint: '/assistants/:id/artifacts', kind: 'membership', routeParams: { id: assistantId } }
      ])
  }

  hasBackfilledPastOutputs(): boolean {
    return this.hasBackfilledPastOutputsTx(this.db)
  }

  private hasBackfilledPastOutputsTx(tx: DbOrTx): boolean {
    return Boolean(
      tx.select({ key: appStateTable.key }).from(appStateTable).where(eq(appStateTable.key, BACKFILL_KEY)).get()
    )
  }

  commitPastOutputs(images: readonly PastAssistantImage[]): void {
    const changed = application.get('DbService').withWriteTx((tx) => {
      if (this.hasBackfilledPastOutputsTx(tx)) return false
      this.insertPastAssistantImagesTx(tx, images)
      tx.insert(appStateTable)
        .values({ key: BACKFILL_KEY, value: { completedAt: Date.now() } })
        .run()
      return true
    })
    if (changed) {
      notifyDataApiDataChange([{ endpoint: '/assistants/:id/artifacts', kind: 'membership' }])
    }
  }

  /** Images from successful tool calls, including those in restorable topics. */
  readPastAssistantImages(): PastAssistantImage[] {
    const messages = this.db
      .select({ topicId: topicTable.id, data: messageTable.data, createdAt: messageTable.createdAt })
      .from(messageTable)
      .innerJoin(topicTable, eq(topicTable.id, messageTable.topicId))
      .where(
        and(
          isNotNull(topicTable.assistantId),
          isNull(messageTable.deletedAt),
          sql`${messageTable.data} LIKE ${`%${GENERATE_IMAGE_TOOL_NAME}%`}`
        )
      )
      .all()
    const images = new Map<string, PastAssistantImage>()
    for (const message of messages) {
      for (const call of successfulToolCalls(message.data, (name) => name === GENERATE_IMAGE_TOOL_NAME)) {
        const output = Array.isArray(call.output) ? call.output : (call.output as { content?: unknown })?.content
        if (!Array.isArray(output)) continue
        for (const item of output) {
          const image = generateImageOutputItemSchema.safeParse(item)
          if (!image.success) continue
          const key = `${message.topicId}\n${image.data.id}`
          if ((images.get(key)?.reportedAt ?? -1) > message.createdAt) continue
          images.set(key, { fileEntryId: image.data.id, topicId: message.topicId, reportedAt: message.createdAt })
        }
      }
    }
    return [...images.values()]
  }

  private insertPastAssistantImagesTx(tx: DbOrTx, images: readonly PastAssistantImage[]): void {
    if (!images.length) return
    const indexed = new Set(
      tx
        .select({ topicId: artifactTable.topicId, fileEntryId: artifactTable.fileEntryId })
        .from(artifactTable)
        .where(isNotNull(artifactTable.topicId))
        .all()
        .map((row) => `${row.topicId}\n${row.fileEntryId}`)
    )
    for (const image of images) {
      if (indexed.has(`${image.topicId}\n${image.fileEntryId}`)) continue
      const topic = tx
        .select({ assistantId: topicTable.assistantId })
        .from(topicTable)
        .where(eq(topicTable.id, image.topicId))
        .get()
      if (!topic?.assistantId) continue
      const file = tx
        .select({ name: fileEntryTable.name, ext: fileEntryTable.ext, size: fileEntryTable.size })
        .from(fileEntryTable)
        .where(eq(fileEntryTable.id, image.fileEntryId))
        .get()
      if (!file) continue
      const title = file.ext ? `${file.name}.${file.ext}` : file.name
      tx.insert(artifactTable)
        .values({ ...image, title, size: file.size })
        .run()
    }
  }

  /** Outputs from the owner's live sessions or topics, newest first, with the totals of every kind. */
  list(assistantId: string, query: ListArtifactsQuery = {}): ArtifactList {
    const where = (...extra: (SQL | undefined)[]) =>
      and(
        eq(topicTable.assistantId, assistantId),
        isNull(topicTable.deletedAt),
        isNull(fileEntryTable.deletedAt),
        ...extra
      )
    const fileJoin = and(eq(fileEntryTable.id, artifactTable.fileEntryId), eq(fileEntryTable.origin, 'internal'))
    const kind = getArtifactKind(
      sql`coalesce(${artifactTable.path}, ${fileEntryTable.name} || '.' || nullif(${fileEntryTable.ext}, ''), ${fileEntryTable.name})`
    )

    const rows = this.db
      .select({
        artifact: artifactTable,
        kind,
        sourceId: topicTable.id,
        sourceName: topicTable.name
      })
      .from(artifactTable)
      .innerJoin(topicTable, eq(topicTable.id, artifactTable.topicId))
      .innerJoin(fileEntryTable, fileJoin)
      .where(where(query.kind ? eq(kind, query.kind) : undefined))
      .orderBy(desc(artifactTable.reportedAt), desc(sql`${artifactTable}.rowid`))
      .limit(ARTIFACT_LIST_LIMIT)
      .all()
    const totals = this.db
      .select({ kind, count: count() })
      .from(artifactTable)
      .innerJoin(topicTable, eq(topicTable.id, artifactTable.topicId))
      .innerJoin(fileEntryTable, fileJoin)
      .where(where())
      .groupBy(kind)
      .all()

    const counts = { all: 0, page: 0, media: 0, file: 0 }
    for (const total of totals) {
      counts[total.kind] = total.count
      counts.all += total.count
    }
    return {
      items: rows.map(({ artifact, kind, sourceId, sourceName }) => ({
        id: artifact.id,
        sourceId,
        sourceName,
        fileEntryId: artifact.fileEntryId ?? undefined,
        title: artifact.title,
        kind,
        size: artifact.size ?? undefined,
        reportedAt: timestampToISO(artifact.reportedAt)
      })),
      counts
    }
  }
}

export const artifactService = new ArtifactService()
