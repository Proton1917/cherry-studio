import { setupTestDatabase } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { appStateTable } from '@data/db/schemas/appState'
import { assistantTable } from '@data/db/schemas/assistant'
import { fileEntryTable } from '@data/db/schemas/file'
import { assistantAvatarFileRefTable } from '@data/db/schemas/fileRelations'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { DefaultAssistantAvatarUpgradeSeeder } from '@data/db/seeding/seeders/defaultAssistantAvatarUpgradeSeeder'
import { DEFAULT_ASSISTANT_EMOJI, LEGACY_DEFAULT_ASSISTANT_EMOJI } from '@shared/data/presets/defaultAssistant'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

describe('bootstrap assistant avatar upgrade', () => {
  const dbh = setupTestDatabase()

  function addAssistant(id: string, createdAt: number, emoji: string, orderKey: string) {
    dbh.db
      .insert(assistantTable)
      .values({
        id,
        createdAt,
        updatedAt: 2400,
        orderKey,
        name: 'My edited assistant',
        prompt: 'Use short paragraphs.',
        settings: DEFAULT_ASSISTANT_SETTINGS,
        emoji
      })
      .run()
  }

  function addBootstrap(emoji: string = LEGACY_DEFAULT_ASSISTANT_EMOJI) {
    addAssistant('bootstrap', 1001, emoji, 'a0')
    dbh.db
      .insert(topicTable)
      .values({
        id: 'original-topic',
        assistantId: 'bootstrap',
        orderKey: 'a0',
        createdAt: 1002
      })
      .run()
    dbh.db
      .insert(messageTable)
      .values({
        topicId: 'original-topic',
        role: 'root',
        parentId: null,
        status: 'success',
        siblingsGroupId: 0,
        data: { parts: [] },
        createdAt: 1003
      })
      .run()
    dbh.db
      .insert(appStateTable)
      .values([
        { key: 'seed:presetProvider', value: { version: '1' }, createdAt: 1000, updatedAt: 1000 },
        { key: 'seed:defaultAssistant', value: { version: '1' }, createdAt: 1004, updatedAt: 1004 }
      ])
      .run()
  }

  const read = (id: string) => dbh.db.select().from(assistantTable).where(eq(assistantTable.id, id)).get()

  it('gives only the bootstrap assistant the dot even after unrelated edits', () => {
    addBootstrap()
    addAssistant('later', 2000, LEGACY_DEFAULT_ASSISTANT_EMOJI, 'a1')
    const before = read('bootstrap')

    new DefaultAssistantAvatarUpgradeSeeder().run(dbh.db)

    expect(read('bootstrap')).toEqual({ ...before, emoji: DEFAULT_ASSISTANT_EMOJI })
    expect(read('later')?.emoji).toBe(LEGACY_DEFAULT_ASSISTANT_EMOJI)
  })

  it('keeps the existing photo and its emoji fallback', () => {
    addBootstrap()
    dbh.db
      .insert(fileEntryTable)
      .values({
        id: 'avatar-photo',
        name: 'Avatar',
        ext: 'webp',
        origin: 'internal',
        size: 42
      })
      .run()
    dbh.db.insert(assistantAvatarFileRefTable).values({ sourceId: 'bootstrap', fileEntryId: 'avatar-photo' }).run()

    new DefaultAssistantAvatarUpgradeSeeder().run(dbh.db)

    expect(read('bootstrap')?.emoji).toBe(LEGACY_DEFAULT_ASSISTANT_EMOJI)
    expect(dbh.db.select().from(assistantAvatarFileRefTable).get()?.fileEntryId).toBe('avatar-photo')
  })

  it('keeps a deliberately chosen emoji on the bootstrap assistant', () => {
    addBootstrap('🐼')

    new DefaultAssistantAvatarUpgradeSeeder().run(dbh.db)

    expect(read('bootstrap')?.emoji).toBe('🐼')
  })

  it('keeps the smile when the bootstrap journal bounds identify more than one possible assistant', () => {
    addBootstrap()
    addAssistant('ambiguous', 1002, LEGACY_DEFAULT_ASSISTANT_EMOJI, 'a1')

    new DefaultAssistantAvatarUpgradeSeeder().run(dbh.db)

    expect(read('bootstrap')?.emoji).toBe(LEGACY_DEFAULT_ASSISTANT_EMOJI)
    expect(read('ambiguous')?.emoji).toBe(LEGACY_DEFAULT_ASSISTANT_EMOJI)
  })
})
