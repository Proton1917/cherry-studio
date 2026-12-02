import type { Database } from 'better-sqlite3'
import type { Query } from 'drizzle-orm'

export function parseJsonSortKey(encoded: string, type: 'string' | 'number') {
  try {
    const key: unknown = JSON.parse(encoded)
    return typeof key === 'string' && type === 'string'
      ? key
      : typeof key === 'number' && type === 'number' && Number.isFinite(key)
        ? key
        : null
  } catch {
    return null
  }
}

type NamedRow = { id: string; name: string }

export function selectNamePage({
  client,
  names,
  after,
  compare,
  limit
}: {
  client: Database
  names: { toSQL(): Query }
  after?: NamedRow
  compare: (a: NamedRow, b: NamedRow) => number
  limit: number
}) {
  const query = names.toSQL()
  const rows = client.prepare<unknown[], NamedRow>(query.sql).iterate(...query.params)
  const page: NamedRow[] = []
  for (const row of rows) {
    if (after && compare(row, after) <= 0) continue
    page.push(row)
    // 分批保留排在最前的一页，排序使用同一个语言区域比较器。
    if (page.length === 2 * limit) {
      page.sort(compare)
      page.length = limit
    }
  }
  return page.sort(compare).slice(0, limit)
}
