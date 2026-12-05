import { resolve } from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { describe, expect, it } from 'vitest'

import { applyMigrations } from '@data/db/applyMigrations'
import { userProviderTable } from '@data/db/schemas/userProvider'
import { modelService } from '@data/services/ModelService'
import { UpdateModelSchema } from '@shared/data/api/schemas/models'

describe('Pro mode harness model configuration', () => {
  const dbh = setupTestDatabase({ beforeMigration: '0045_pro_mode_harness' })

  it('retains manual overrides across refreshes on a migrated model', () => {
    const providerId = 'openrouter'
    const modelId = 'anthropic/claude-sonnet-4.6'
    dbh.db.insert(userProviderTable).values({ providerId, name: 'OpenRouter', orderKey: 'a0' }).run()
    dbh.sqlite
      .prepare(`INSERT INTO user_model
        (id, provider_id, model_id, name, capabilities, supports_streaming, order_key, created_at, updated_at)
        VALUES (?, ?, ?, ?, '[]', 1, 'a0', 1000, 2000)`)
      .run(`${providerId}::${modelId}`, providerId, modelId, 'My Sonnet')

    applyMigrations(dbh.db, resolve('migrations/sqlite-drizzle'))
    expect(modelService.getByKey(providerId, modelId)).toMatchObject({ name: 'My Sonnet', proModeHarness: undefined })

    const save = (proModeHarness: boolean | null) =>
      modelService.update(providerId, modelId, UpdateModelSchema.parse({ proModeHarness }))

    save(true)
    modelService.syncOpenRouterMetadata([
      { apiModelId: modelId, outputModalities: ['text'], capabilities: ['reasoning'] }
    ])
    expect(modelService.getByKey(providerId, modelId)).toMatchObject({
      capabilities: ['reasoning'],
      outputModalities: ['text'],
      proModeHarness: true
    })

    save(false)
    modelService.syncOpenRouterMetadata([{ apiModelId: modelId, outputModalities: ['text'], capabilities: [] }])
    expect(modelService.getByKey(providerId, modelId).proModeHarness).toBe(false)

    save(null)
    expect(modelService.getByKey(providerId, modelId).proModeHarness).toBeUndefined()
  })
})
