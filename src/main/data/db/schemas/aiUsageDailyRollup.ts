import { sql } from 'drizzle-orm'
import { integer, primaryKey, real, sqliteTable, sqliteView, text } from 'drizzle-orm/sqlite-core'

import type { Currency } from '@shared/data/types/model'

import { aiUsageRecordTable } from './aiUsageRecord'

/** 每日用量汇总只保留模型、供应商、币种与累计数值。 */
export const aiUsageDailyRollupTable = sqliteTable(
  'ai_usage_daily_rollup',
  {
    day: text().notNull(),
    providerId: text().notNull(),
    modelId: text().notNull(),
    currency: text().notNull(),
    requestCount: integer().notNull(),
    estimatedRequestCount: integer().notNull(),
    unpricedRequestCount: integer().notNull(),
    inputTokens: integer().notNull(),
    outputTokens: integer().notNull(),
    totalTokens: integer().notNull(),
    reasoningTokens: integer().notNull(),
    noCacheTokens: integer().notNull(),
    cacheReadTokens: integer().notNull(),
    cacheWriteTokens: integer().notNull(),
    imageCount: integer().notNull(),
    reportedCost: real().notNull(),
    computedCost: real().notNull()
  },
  (table) => [primaryKey({ columns: [table.day, table.providerId, table.modelId, table.currency] })]
)

/** 统计查询合并调用明细与每日汇总。 */
export const aiUsageMetricsView = sqliteView('ai_usage_metrics', {
  day: text('day'),
  createdAt: integer('created_at'),
  providerId: text('provider_id'),
  providerName: text('provider_name'),
  modelId: text('model_id'),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  sourceName: text('source_name'),
  sourceIcon: text('source_icon'),
  apiKeyId: text('api_key_id'),
  apiKeyLabel: text('api_key_label'),
  apiKeyMasked: text('api_key_masked'),
  apiKeyAttribution: text('api_key_attribution'),
  authMethod: text('auth_method'),
  costCurrency: text('cost_currency').$type<Currency>(),
  cost: real('cost'),
  recordCount: integer('record_count'),
  requestCount: integer('request_count'),
  estimatedRequestCount: integer('estimated_request_count'),
  unpricedRequestCount: integer('unpriced_request_count'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  totalTokens: integer('total_tokens'),
  noCacheTokens: integer('no_cache_tokens'),
  cacheReadTokens: integer('cache_read_tokens'),
  cacheWriteTokens: integer('cache_write_tokens')
}).as(sql`
  SELECT NULL AS day, created_at, provider_id, provider_name, model_id,
    source_type, source_id, source_name, source_icon,
    api_key_id, api_key_label, api_key_masked, api_key_attribution, auth_method,
    cost_currency, cost, 1 AS record_count, request_count,
    CASE WHEN record_kind = 'legacy-aggregate' THEN request_count ELSE 0 END AS estimated_request_count,
    CASE WHEN cost IS NULL THEN request_count ELSE 0 END AS unpriced_request_count,
    input_tokens, output_tokens,
    coalesce(total_tokens, coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) AS total_tokens,
    no_cache_tokens, cache_read_tokens, cache_write_tokens
  FROM ${aiUsageRecordTable}
  UNION ALL
  SELECT day, NULL, nullif(provider_id, ''), NULL, nullif(model_id, ''),
    NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, 'unknown', NULL,
    nullif(currency, ''), reported_cost + computed_cost, 0, request_count,
    estimated_request_count, unpriced_request_count,
    input_tokens, output_tokens, total_tokens, no_cache_tokens, cache_read_tokens, cache_write_tokens
  FROM ${aiUsageDailyRollupTable}
`)
