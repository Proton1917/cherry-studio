import { sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

import { createUpdateTimestamps, orderKeyColumns, scopedOrderKeyIndex, uuidPrimaryKey } from './_columnHelpers'

// 保留历史数据表及文件引用的外键。Drizzle 迁移生成器使用这些表定义。
export const miniAppTable = sqliteTable(
  'mini_app',
  {
    appId: text('app_id').primaryKey(),
    presetMiniAppId: text('preset_mini_app_id'),
    kind: text().notNull().default('site'),
    name: text().notNull(),
    url: text().notNull(),
    logoKey: text('logo_key'),
    status: text().notNull().default('enabled'),
    ...orderKeyColumns,
    bordered: integer({ mode: 'boolean' }).notNull().default(true),
    background: text(),
    supportedRegions: text('supported_regions', { mode: 'json' }),
    configuration: text({ mode: 'json' }),
    nameKey: text(),
    ...createUpdateTimestamps
  },
  (t) => [
    scopedOrderKeyIndex('mini_app', 'status')(t),
    index('mini_app_preset_mini_app_id_idx').on(t.presetMiniAppId),
    check('mini_app_status_check', sql`${t.status} IN ('enabled', 'disabled', 'pinned')`),
    check('mini_app_kind_check', sql`${t.kind} IN ('site', 'app')`)
  ]
)

export const miniAppInstallationTable = sqliteTable(
  'mini_app_installation',
  {
    appId: text('app_id')
      .primaryKey()
      .references(() => miniAppTable.appId, { onDelete: 'cascade' }),
    version: text().notNull(),
    contentHash: text('content_hash').notNull(),
    source: text().notNull(),
    sourceUrl: text('source_url'),
    sourceOrigin: text('source_origin'),
    sourceOriginCn: text('source_origin_cn'),
    manifestJson: text('manifest_json', { mode: 'json' }).notNull(),
    previousManifestJson: text('previous_manifest_json', { mode: 'json' }),
    previousContentHash: text('previous_content_hash'),
    previousGrantsJson: text('previous_grants_json', { mode: 'json' }),
    previousConsentedDeclaredJson: text('previous_consented_declared_json', { mode: 'json' }),
    consentedDeclaredJson: text('consented_declared_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    aiModelId: text('ai_model_id'),
    aiQuickModelId: text('ai_quick_model_id'),
    ...createUpdateTimestamps
  },
  (t) => [
    check('mai_source_check', sql`${t.source} IN ('file', 'url', 'builtin')`),
    check(
      'mai_rollback_snapshot_all_or_none',
      sql`(${t.previousContentHash} IS NULL AND ${t.previousManifestJson} IS NULL
           AND ${t.previousGrantsJson} IS NULL AND ${t.previousConsentedDeclaredJson} IS NULL)
          OR (${t.previousContentHash} IS NOT NULL AND ${t.previousManifestJson} IS NOT NULL
              AND ${t.previousGrantsJson} IS NOT NULL AND ${t.previousConsentedDeclaredJson} IS NOT NULL)`
    ),
    check(
      'mai_source_consistency',
      sql`(${t.source} IN ('file', 'builtin') AND ${t.sourceUrl} IS NULL AND ${t.sourceOrigin} IS NULL
           AND ${t.sourceOriginCn} IS NULL)
          OR (${t.source} = 'url' AND ${t.sourceUrl} IS NOT NULL AND ${t.sourceOrigin} IS NOT NULL)`
    )
  ]
)

export const miniAppGrantTable = sqliteTable(
  'mini_app_grant',
  {
    id: uuidPrimaryKey(),
    appId: text('app_id')
      .notNull()
      .references(() => miniAppTable.appId, { onDelete: 'cascade' }),
    permission: text().notNull(),
    grantedVersion: text('granted_version').notNull(),
    ...createUpdateTimestamps
  },
  (t) => [uniqueIndex('mag_app_permission_unique_idx').on(t.appId, t.permission)]
)
