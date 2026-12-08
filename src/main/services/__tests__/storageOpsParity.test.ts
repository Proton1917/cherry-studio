import { createRequire } from 'node:module'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

import { setupTestDatabase, withRoot } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { messageService } from '@data/services/MessageService'
import { buildSearchSnippet, stripMarkdownFormatting } from '@main/utils/searchSnippet'
import type { TopicMessageContentSearchItem } from '@shared/data/api/schemas/search'
import type { CursorPaginationResponse } from '@shared/data/api/types'
import type { MessageData } from '@shared/data/types/message'
import { splitKeywordsToTerms } from '@shared/utils/keywordSearch'

interface NativeMessageSearchQuery {
  q: string
  cursor?: string
  limit?: number
  createdAtFrom?: string
  topicId?: string
}

interface NativeStorageOpsReader {
  searchMessages(query: NativeMessageSearchQuery): CursorPaginationResponse<TopicMessageContentSearchItem>
  close(): void
}

interface StorageOpsAddon {
  searchMessages(
    dbPath: string,
    query: NativeMessageSearchQuery
  ): CursorPaginationResponse<TopicMessageContentSearchItem>
  searchMessagesAsync(
    dbPath: string,
    query: NativeMessageSearchQuery
  ): Promise<CursorPaginationResponse<TopicMessageContentSearchItem>>
  StorageOpsReader: new (dbPath: string) => NativeStorageOpsReader
  splitKeywordsToTerms(keywords: string): string[]
  stripMarkdownFormatting(text: string): string
  buildSearchSnippet(text: string, terms: string[]): string
}

const require = createRequire(import.meta.url)
const addonPath = join(
  process.cwd(),
  'resources',
  'binaries',
  `${process.platform}-${process.arch}`,
  'storage-ops.node'
)
const storageOps = require(addonPath) as StorageOpsAddon

function partsText(text: string): MessageData {
  return { parts: [{ type: 'text', text }] as MessageData['parts'] }
}

function assertExactSearchParity(
  dbPath: string,
  reader: NativeStorageOpsReader,
  query: NativeMessageSearchQuery
): CursorPaginationResponse<TopicMessageContentSearchItem> {
  const tsResult = messageService.search(query)
  const rustStateless = storageOps.searchMessages(dbPath, query)
  const rustPooled = reader.searchMessages(query)

  expect(rustStateless).toEqual(tsResult)
  expect(rustPooled).toEqual(tsResult)
  expect(rustStateless.nextCursor).toBe(tsResult.nextCursor)
  expect(rustPooled.nextCursor).toBe(tsResult.nextCursor)
  expect(rustStateless.items.length).toBe(tsResult.items.length)

  for (let i = 0; i < tsResult.items.length; i += 1) {
    const tsItem = tsResult.items[i]
    const rustItem = rustStateless.items[i]
    expect(rustItem.messageId).toBe(tsItem.messageId)
    expect(rustItem.topicId).toBe(tsItem.topicId)
    expect(rustItem.topicName).toBe(tsItem.topicName)
    expect(rustItem.topicAssistantId).toBe(tsItem.topicAssistantId)
    expect(rustItem.role).toBe(tsItem.role)
    expect(rustItem.topicCreatedAt).toBe(tsItem.topicCreatedAt)
    expect(rustItem.topicUpdatedAt).toBe(tsItem.topicUpdatedAt)
    expect(rustItem.snippet).toBe(tsItem.snippet)
    expect(rustItem.createdAt).toBe(tsItem.createdAt)
  }

  return tsResult
}

describe('storage-ops Rust vs TypeScript strict parity', () => {
  const dbh = setupTestDatabase()

  describe('pure text & snippet primitives', () => {
    it('matches splitKeywordsToTerms across quotes, whitespace, CJK, emoji, and wildcards', () => {
      const inputs = [
        '',
        '   \t\n  ',
        'needle',
        'Alpha   NEEDLE',
        '"quoted phrase" \'single quoted\' plain',
        '"unclosed quote phrase',
        '50% 50_ path\\to\\file',
        '中文 爬虫 🚀引擎 C# F#',
        '"" \'\'   valid'
      ]

      for (const input of inputs) {
        expect(storageOps.splitKeywordsToTerms(input)).toEqual(splitKeywordsToTerms(input))
      }
    })

    it('matches stripMarkdownFormatting across fenced code, links, headings, tags, and hashes', () => {
      const inputs = [
        'Plain text without markdown',
        '```ts\nconst x = 1\n```\nAfter code',
        '```\nplain fence\n```',
        '![alt text](https://example.com/a.png) and [docs](https://example.com)',
        '**bold** and *italic* and `inline_code` and <span class="x">html</span>',
        '# H1\n## H2\n###### H6\n####### NotHeading\n我在用 C# 和 F# 写爬虫',
        'Line with\r\nCRLF and **nested [link](url)**'
      ]

      for (const input of inputs) {
        expect(storageOps.stripMarkdownFormatting(input)).toBe(stripMarkdownFormatting(input))
      }
    })

    it('matches buildSearchSnippet on context lines, max lines, long lines, multiple fragments, and emoji UTF-16 lengths', () => {
      const cases: Array<{ text: string; terms: string[] }> = [
        {
          text: '# Heading\nBefore\n**needle** in [docs](https://example.com) with `code` and <span>tag</span>.\nAfter',
          terms: ['needle']
        },
        {
          text: `${'a'.repeat(90)}needle${'b'.repeat(90)}target${'c'.repeat(90)}`,
          terms: ['needle', 'target']
        },
        {
          // More than 3 fragments triggers the extra trailing ellipsis and 160 UTF-16 truncation
          text: `${'a'.repeat(100)}hit${'b'.repeat(100)}hit${'c'.repeat(100)}hit${'d'.repeat(100)}hit${'e'.repeat(100)}`,
          terms: ['hit']
        },
        {
          // Emoji surrogate pairs (2 UTF-16 code units each) in long lines
          text: `${'🚀'.repeat(45)}needle${'🔥'.repeat(45)}target${'✨'.repeat(45)}`,
          terms: ['needle', 'target']
        },
        {
          // CJK long line without match falls back to 160 chars + ...
          text: `${'汉'.repeat(200)}`,
          terms: ['不存在']
        },
        {
          // Multi-line > 12 lines with CRLF normalization
          text: Array.from({ length: 25 }, (_, i) => `Line ${i}: ${i === 2 || i === 18 ? 'needle' : 'filler'}`).join(
            '\r\n'
          ),
          terms: ['needle']
        },
        {
          // Many matched lines exceeding MAX_LINES=12
          text: Array.from({ length: 20 }, (_, i) => `Row ${i} has needle`).join('\n'),
          terms: ['needle']
        }
      ]

      for (const { text, terms } of cases) {
        expect(storageOps.buildSearchSnippet(text, terms)).toBe(buildSearchSnippet(text, terms, 'substring'))
      }
    })
  })

  describe('MessageService.search end-to-end SQLite parity', () => {
    async function seedDiverseCorpus() {
      await dbh.db.insert(topicTable).values([
        {
          id: 'topic-main',
          name: '主话题 🚀',
          assistantId: null,
          activeNodeId: 'm-10',
          orderKey: 'a0',
          createdAt: 1_000,
          updatedAt: 2_000
        },
        {
          id: 'topic-other',
          name: 'Secondary Topic',
          assistantId: null,
          activeNodeId: 'm-20',
          orderKey: 'a1',
          createdAt: 1_500,
          updatedAt: 2_500
        },
        {
          id: 'topic-deleted',
          name: 'Deleted Topic',
          assistantId: null,
          activeNodeId: 'm-del-topic',
          orderKey: 'a2',
          createdAt: 1_600,
          updatedAt: 2_600,
          deletedAt: 9_999
        }
      ])

      const longEmojiLine = `${'🚀'.repeat(45)}needle${'中文'.repeat(30)}target${'✨'.repeat(45)}`
      const manyLines = Array.from(
        { length: 20 },
        (_, i) => `第${i}行 ${i % 5 === 0 ? '**Needle** 50% path\\to\\file' : '普通填充内容'}`
      ).join('\r\n')

      await dbh.db.insert(messageTable).values([
        ...withRoot('topic-main', [
          {
            id: 'm-01',
            parentId: null,
            topicId: 'topic-main',
            role: 'user',
            data: partsText('Hello NEEDLE world! Save 50% off and check 50_ underscore and path\\to\\file.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 100,
            updatedAt: 100
          },
          {
            id: 'm-02',
            parentId: 'm-01',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText('Save 50X off today — literal wildcard control row.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 200,
            updatedAt: 200
          },
          {
            id: 'm-03',
            parentId: 'm-02',
            topicId: 'topic-main',
            role: 'assistant',
            data: {
              parts: [
                { type: 'reasoning', text: 'hiddenReasoningOnlyToken should not be indexed' },
                { type: 'text', text: '我在用 C# 写一个人工智能爬虫 🚀引擎' },
                {
                  type: 'dynamic-tool',
                  toolName: 'search_web',
                  toolCallId: 'tc-1',
                  state: 'output-available',
                  input: { q: 'toolInputHiddenToken' },
                  output: { ok: true }
                },
                {
                  type: 'file',
                  mediaType: 'text/plain',
                  url: 'file:///tmp/hiddenFileToken.txt',
                  filename: 'hiddenFileToken.txt'
                },
                { type: 'data-code', data: { content: 'const codePartNeedle = "50%"', language: 'ts' } },
                { type: 'data-translation', data: { content: 'translatedPartNeedle 翻译片段' } },
                {
                  type: 'data-compact',
                  data: { content: 'compactContentNeedle', compactedContent: 'compactedExtraNeedle' }
                },
                { type: 'data-error', data: { message: 'errorPartNeedle failed' } }
              ] as MessageData['parts']
            },
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 300,
            updatedAt: 300
          },
          {
            id: 'm-04',
            parentId: 'm-03',
            topicId: 'topic-main',
            role: 'system',
            data: partsText('System role message with needle and tie timestamp.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 400,
            updatedAt: 400
          },
          {
            id: 'm-05',
            parentId: 'm-04',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText('Tie timestamp message B with needle.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 400,
            updatedAt: 400
          },
          {
            id: 'm-06',
            parentId: 'm-05',
            topicId: 'topic-main',
            role: 'user',
            data: partsText('Tie timestamp message C with needle.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 400,
            updatedAt: 400
          },
          {
            id: 'm-07',
            parentId: 'm-06',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText(longEmojiLine),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 500,
            updatedAt: 500
          },
          {
            id: 'm-08',
            parentId: 'm-07',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText(manyLines),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 600,
            updatedAt: 600
          },
          {
            id: 'm-09-deleted',
            parentId: 'm-08',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText('Soft-deleted needle should never appear.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 700,
            updatedAt: 700,
            deletedAt: 750
          },
          {
            id: 'm-10',
            parentId: 'm-08',
            topicId: 'topic-main',
            role: 'assistant',
            data: partsText('Only markdown formatting: **needle** in [link](https://example.com/needle-url)'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 800,
            updatedAt: 800
          }
        ]),
        ...withRoot('topic-other', [
          {
            id: 'm-20',
            parentId: null,
            topicId: 'topic-other',
            role: 'assistant',
            data: partsText('Another topic with needle and 爬虫 and 人工智能.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 450,
            updatedAt: 450
          }
        ]),
        ...withRoot('topic-deleted', [
          {
            id: 'm-del-topic',
            parentId: null,
            topicId: 'topic-deleted',
            role: 'assistant',
            data: partsText('Deleted topic needle should never appear.'),
            status: 'success',
            siblingsGroupId: 0,
            createdAt: 900,
            updatedAt: 900
          }
        ])
      ])
    }

    it('matches empty queries, no hits, case-insensitivity, LIKE wildcards, CJK, emoji, and multi-part extraction', async () => {
      await seedDiverseCorpus()
      const dbPath = dbh.sqlite.name
      const reader = new storageOps.StorageOpsReader(dbPath)
      try {
        // Empty / whitespace / no-match queries
        expect(assertExactSearchParity(dbPath, reader, { q: '' }).items).toHaveLength(0)
        expect(assertExactSearchParity(dbPath, reader, { q: '   \t ' }).items).toHaveLength(0)
        expect(assertExactSearchParity(dbPath, reader, { q: 'definitelyNotPresentToken' }).items).toHaveLength(0)

        // Unindexed parts (reasoning, tool, file) must not match
        expect(assertExactSearchParity(dbPath, reader, { q: 'hiddenReasoningOnlyToken' }).items).toHaveLength(0)
        expect(assertExactSearchParity(dbPath, reader, { q: 'toolInputHiddenToken' }).items).toHaveLength(0)
        expect(assertExactSearchParity(dbPath, reader, { q: 'hiddenFileToken' }).items).toHaveLength(0)

        // Indexed multi-part types
        expect(assertExactSearchParity(dbPath, reader, { q: 'codePartNeedle' }).items.map((i) => i.messageId)).toEqual([
          'm-03'
        ])
        expect(
          assertExactSearchParity(dbPath, reader, { q: 'translatedPartNeedle' }).items.map((i) => i.messageId)
        ).toEqual(['m-03'])
        expect(
          assertExactSearchParity(dbPath, reader, { q: 'compactContentNeedle' }).items.map((i) => i.messageId)
        ).toEqual(['m-03'])
        expect(
          assertExactSearchParity(dbPath, reader, { q: 'compactedExtraNeedle' }).items.map((i) => i.messageId)
        ).toEqual(['m-03'])
        expect(assertExactSearchParity(dbPath, reader, { q: 'errorPartNeedle' }).items.map((i) => i.messageId)).toEqual(
          ['m-03']
        )

        // SQL LIKE wildcards treated as literal text
        expect(assertExactSearchParity(dbPath, reader, { q: '50%' }).items.map((i) => i.messageId)).toEqual([
          'm-08',
          'm-03',
          'm-01'
        ])
        expect(assertExactSearchParity(dbPath, reader, { q: '50_' }).items.map((i) => i.messageId)).toEqual(['m-01'])
        expect(assertExactSearchParity(dbPath, reader, { q: 'path\\to\\file' }).items.map((i) => i.messageId)).toEqual([
          'm-08',
          'm-01'
        ])

        // <3-codepoint CJK (direct scan) vs >=3-codepoint CJK (FTS5 trigram) vs Emoji vs case-insensitive
        expect(assertExactSearchParity(dbPath, reader, { q: '爬虫' }).items.map((i) => i.messageId)).toEqual([
          'm-20',
          'm-03'
        ])
        expect(assertExactSearchParity(dbPath, reader, { q: '人工智能' }).items.map((i) => i.messageId)).toEqual([
          'm-20',
          'm-03'
        ])
        expect(assertExactSearchParity(dbPath, reader, { q: '🚀' }).items.map((i) => i.messageId)).toEqual([
          'm-07',
          'm-03'
        ])
        expect(assertExactSearchParity(dbPath, reader, { q: '🚀引擎' }).items.map((i) => i.messageId)).toEqual(['m-03'])
        expect(assertExactSearchParity(dbPath, reader, { q: 'C#' }).items.map((i) => i.messageId)).toEqual(['m-03'])

        // Markdown link URL stripped before matching -> 'needle-url' must not match
        expect(assertExactSearchParity(dbPath, reader, { q: 'needle-url' }).items).toHaveLength(0)

        // Multi-term AND + quoted phrase + topicId + createdAtFrom
        assertExactSearchParity(dbPath, reader, { q: 'NEEDLE target' })
        assertExactSearchParity(dbPath, reader, { q: '"tie timestamp" needle' })
        assertExactSearchParity(dbPath, reader, { q: 'needle', topicId: 'topic-main' })
        assertExactSearchParity(dbPath, reader, { q: 'needle', topicId: 'topic-other' })
        assertExactSearchParity(dbPath, reader, { q: 'needle', createdAtFrom: '1970-01-01T00:00:00.400Z' })
        assertExactSearchParity(dbPath, reader, { q: 'needle', createdAtFrom: '1970-01-01T08:00:00.450+08:00' })
        assertExactSearchParity(dbPath, reader, { q: 'needle', createdAtFrom: 'not-a-valid-date' })
      } finally {
        reader.close()
      }
    })

    it('matches cursor pagination across tie-breakers, mid-pagination soft-delete, and limit edge cases', async () => {
      await seedDiverseCorpus()
      const dbPath = dbh.sqlite.name
      const reader = new storageOps.StorageOpsReader(dbPath)
      try {
        // Walk all pages with limit=2 and verify every page + cursor matches 100%
        let cursor: string | undefined
        const collectedIds: string[] = []
        let guard = 0
        do {
          const page = assertExactSearchParity(dbPath, reader, { q: 'needle', limit: 2, cursor })
          collectedIds.push(...page.items.map((i) => i.messageId))
          cursor = page.nextCursor
          guard += 1
          expect(guard).toBeLessThan(20)
        } while (cursor !== undefined)

        expect(collectedIds).toEqual(['m-10', 'm-08', 'm-07', 'm-20', 'm-06', 'm-05', 'm-04', 'm-03', 'm-01'])

        // Mid-pagination soft-delete on boundary row
        const firstPage = assertExactSearchParity(dbPath, reader, { q: 'needle', limit: 2 })
        await dbh.db.update(messageTable).set({ deletedAt: 1000 }).where(eq(messageTable.id, 'm-08'))
        assertExactSearchParity(dbPath, reader, { q: 'needle', limit: 2, cursor: firstPage.nextCursor })

        // limit = 0 edge case
        assertExactSearchParity(dbPath, reader, { q: 'needle', limit: 0 })
      } finally {
        reader.close()
      }
    })

    it('rejects malformed cursors consistently with TS', () => {
      const dbPath = dbh.sqlite.name
      const reader = new storageOps.StorageOpsReader(dbPath)
      const invalidCursors = ['', 'not-a-cursor', 'abc:m-01', ':m-01', '100:', 'NaN:m-01', 'Infinity:m-01']
      try {
        for (const badCursor of invalidCursors) {
          expect(() => messageService.search({ q: 'needle', cursor: badCursor })).toThrow()
          expect(() => storageOps.searchMessages(dbPath, { q: 'needle', cursor: badCursor })).toThrow(
            /Invalid message search cursor/
          )
          expect(() => reader.searchMessages({ q: 'needle', cursor: badCursor })).toThrow(
            /Invalid message search cursor/
          )
        }
      } finally {
        reader.close()
      }
    })
  })

  describe('large dataset benchmark & parity (2,000 messages)', () => {
    it('maintains 100% parity and benchmarks TS vs Rust latency', async () => {
      const topicCount = 10
      const messagesPerTopic = 200
      const topics = Array.from({ length: topicCount }, (_, t) => ({
        id: `bench-topic-${t}`,
        name: `性能基准话题 ${t}`,
        assistantId: null,
        activeNodeId: `bench-msg-${t}-${messagesPerTopic - 1}`,
        orderKey: `b${String(t).padStart(3, '0')}`,
        createdAt: 1_700_000_000_000 + t * 1_000,
        updatedAt: 1_700_000_000_000 + t * 1_000
      }))
      await dbh.db.insert(topicTable).values(topics)

      // Bulk insert inside one transaction for fast seeding
      const baseTs = 1_700_000_100_000
      dbh.sqlite.transaction(() => {
        for (let t = 0; t < topicCount; t += 1) {
          const topicId = `bench-topic-${t}`
          const rows = Array.from({ length: messagesPerTopic }, (_, m) => {
            const idx = t * messagesPerTopic + m
            const hasTarget = idx % 7 === 0
            const hasWildcard = idx % 13 === 0
            const text = [
              `# Section ${idx}`,
              `Ordinary conversation paragraph with [reference](https://example.com/${idx}) and \`inline_${idx}\` and **bold note**.`,
              '```ts',
              `export function handleItem_${idx}(input: string) {`,
              `  return input.trim() + " — processed ${idx}"`,
              '}',
              '```',
              hasTarget
                ? `${'🚀'.repeat(25)} Here is the **benchmarkNeedle** and 人工智能分析 in message ${idx} ${'✨'.repeat(25)}`
                : `Regular filler message number ${idx} with 中文内容 and routine discussion across multiple clauses.`,
              hasWildcard ? `Discount rate is 50% for item ${idx} with path\\to\\file.` : 'No discount here.',
              `Summary line ${idx}: <span>footer metadata</span> and concluding thoughts.`
            ].join('\n')
            return {
              id: `bench-msg-${t}-${String(m).padStart(4, '0')}`,
              parentId: m === 0 ? null : `bench-msg-${t}-${String(m - 1).padStart(4, '0')}`,
              topicId,
              role: m % 2 === 0 ? ('user' as const) : ('assistant' as const),
              data: partsText(text),
              status: 'success' as const,
              siblingsGroupId: 0,
              createdAt: baseTs + idx * 10,
              updatedAt: baseTs + idx * 10
            }
          })
          dbh.db.insert(messageTable).values(withRoot(topicId, rows)).run()
        }
      })()

      const dbPath = dbh.sqlite.name
      const reader = new storageOps.StorageOpsReader(dbPath)
      const queries: Array<{ label: string; query: NativeMessageSearchQuery }> = [
        { label: 'FTS5 global (limit=50)', query: { q: 'benchmarkNeedle 人工智能', limit: 50 } },
        { label: 'FTS5 global (limit=200)', query: { q: 'benchmarkNeedle', limit: 200 } },
        { label: 'LIKE wildcard 50% (limit=100)', query: { q: '50%', limit: 100 } },
        { label: 'Short 2-char CJK direct scan (limit=100)', query: { q: '中文', limit: 100 } },
        { label: 'Single-topic direct scan', query: { q: 'benchmarkNeedle', topicId: 'bench-topic-3', limit: 50 } }
      ]

      const iterations = 10
      const summary: Array<{
        label: string
        hits: number
        tsMs: number
        rustPooledMs: number
        rustStatelessMs: number
      }> = []

      try {
        for (const { label, query } of queries) {
          // Strict parity verification first
          const expected = assertExactSearchParity(dbPath, reader, query)

          // Warmup
          messageService.search(query)
          reader.searchMessages(query)
          storageOps.searchMessages(dbPath, query)

          const t0 = performance.now()
          for (let i = 0; i < iterations; i += 1) {
            messageService.search(query)
          }
          const tsMs = (performance.now() - t0) / iterations

          const t1 = performance.now()
          for (let i = 0; i < iterations; i += 1) {
            reader.searchMessages(query)
          }
          const rustPooledMs = (performance.now() - t1) / iterations

          const t2 = performance.now()
          for (let i = 0; i < iterations; i += 1) {
            storageOps.searchMessages(dbPath, query)
          }
          const rustStatelessMs = (performance.now() - t2) / iterations

          summary.push({
            label,
            hits: expected.items.length,
            tsMs: Number(tsMs.toFixed(3)),
            rustPooledMs: Number(rustPooledMs.toFixed(3)),
            rustStatelessMs: Number(rustStatelessMs.toFixed(3))
          })
        }
      } finally {
        reader.close()
      }

      // Emit benchmark summary to test output for reporting
      process.stdout.write(`\n[storage-ops benchmark (2,000 messages, avg over ${iterations} runs)]\n`)
      for (const row of summary) {
        const speedup = row.rustPooledMs > 0 ? (row.tsMs / row.rustPooledMs).toFixed(2) : 'inf'
        process.stdout.write(
          `  - ${row.label}: hits=${row.hits}, TS=${row.tsMs}ms, Rust(pooled)=${row.rustPooledMs}ms (${speedup}x), Rust(stateless)=${row.rustStatelessMs}ms\n`
        )
      }
      expect(summary.length).toBe(queries.length)

      // Verify non-blocking AsyncTask search matches TS 100% under concurrent load
      const asyncResults = await Promise.all(queries.map(({ query }) => storageOps.searchMessagesAsync(dbPath, query)))
      for (let i = 0; i < queries.length; i += 1) {
        const expected = messageService.search(queries[i].query)
        expect(asyncResults[i]).toEqual(expected)
      }
    })
  })
})
