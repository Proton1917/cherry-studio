import { and, asc, desc, eq, gte, like, lt, lte, notExists } from 'drizzle-orm'

import { appStateTable } from '@data/db/schemas/appState'
import { assistantTable } from '@data/db/schemas/assistant'
import { assistantAvatarFileRefTable } from '@data/db/schemas/fileRelations'
import { messageTable } from '@data/db/schemas/message'
import { topicTable } from '@data/db/schemas/topic'
import { DEFAULT_ASSISTANT_EMOJI, LEGACY_DEFAULT_ASSISTANT_EMOJI } from '@shared/data/presets/defaultAssistant'

import type { DbType, ISeeder } from '../../types'

export class DefaultAssistantAvatarUpgradeSeeder implements ISeeder {
  readonly name = 'defaultAssistantAvatarUpgrade'
  readonly description = 'Update the bootstrap assistant avatar to the default dot'
  readonly version = '1'

  run(db: DbType): void {
    db.transaction((tx) => {
      const journal = tx.select().from(appStateTable).where(eq(appStateTable.key, 'seed:defaultAssistant')).get()
      if (!journal) return

      const previousJournal = tx
        .select({ createdAt: appStateTable.createdAt })
        .from(appStateTable)
        .where(and(like(appStateTable.key, 'seed:%'), lt(appStateTable.createdAt, journal.createdAt)))
        .orderBy(desc(appStateTable.createdAt))
        .limit(1)
        .get()
      if (!previousJournal) return

      const [assistant, nextAssistant] = tx
        .select()
        .from(assistantTable)
        .orderBy(asc(assistantTable.createdAt))
        .limit(2)
        .all()
      if (!assistant || assistant.deletedAt !== null || assistant.emoji !== LEGACY_DEFAULT_ASSISTANT_EMOJI) return
      if (assistant.createdAt < previousJournal.createdAt || assistant.createdAt > journal.createdAt) return

      if (nextAssistant && nextAssistant.createdAt <= journal.createdAt) return

      // 初始话题及根消息与默认助手在同一次同步初始化中写入。
      const originalTopic = tx
        .select({ id: topicTable.id })
        .from(topicTable)
        .innerJoin(messageTable, eq(messageTable.topicId, topicTable.id))
        .where(
          and(
            eq(topicTable.assistantId, assistant.id),
            eq(messageTable.role, 'root'),
            gte(topicTable.createdAt, assistant.createdAt),
            gte(messageTable.createdAt, topicTable.createdAt),
            lte(messageTable.createdAt, journal.createdAt)
          )
        )
        .limit(1)
        .get()
      if (!originalTopic) return

      tx.update(assistantTable)
        .set({ emoji: DEFAULT_ASSISTANT_EMOJI, updatedAt: assistant.updatedAt })
        .where(
          and(
            eq(assistantTable.id, assistant.id),
            notExists(
              tx
                .select()
                .from(assistantAvatarFileRefTable)
                .where(eq(assistantAvatarFileRefTable.sourceId, assistant.id))
            )
          )
        )
        .run()
    })
  }
}
