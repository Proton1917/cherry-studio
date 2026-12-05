import { eq, gt, inArray } from 'drizzle-orm'

import { application } from '@application'
import { topicPurgePendingTable, topicTable } from '@data/db/schemas/topic'
import { aiUsageRecordService } from '@data/services/AiUsageRecordService'
import { notificationRecordService } from '@data/services/NotificationRecordService'
import { Sequencer } from '@shared/utils/async/Sequencer'

const sequence = new Sequencer()

const batchSize = 500

export function reclaimPurgedTopics(onlyIds?: readonly string[]): Promise<void> {
  return sequence.queue(async () => {
    const db = application.get('DbService')
    const errors: unknown[] = []
    let after: string | undefined
    for (let offset = 0; !onlyIds || offset < onlyIds.length; offset += batchSize) {
      const pending = db
        .getDb()
        .select({ id: topicPurgePendingTable.id, restored: topicTable.id })
        .from(topicPurgePendingTable)
        .leftJoin(topicTable, eq(topicPurgePendingTable.id, topicTable.id))
        .where(
          onlyIds
            ? inArray(topicPurgePendingTable.id, onlyIds.slice(offset, offset + batchSize))
            : after === undefined
              ? undefined
              : gt(topicPurgePendingTable.id, after)
        )
        .orderBy(topicPurgePendingTable.id)
        .limit(batchSize)
        .all()
      if (pending.length === 0) {
        if (onlyIds) continue
        break
      }
      after = pending[pending.length - 1].id
      const topicIds = pending.filter((row) => row.restored === null).map((row) => row.id)
      if (topicIds.length) {
        application.get('IpcApiService').broadcast('trash.topics.purged', { topicIds })
        aiUsageRecordService.notifyChatUsagePurged()
        notificationRecordService.notifyTopicsPurged()
        try {
          await application.get('TraceStorageService').purgeTopics(topicIds)
        } catch (error) {
          errors.push(error)
          continue
        }
      }
      db.withWriteTx((tx) => {
        tx.delete(topicPurgePendingTable)
          .where(
            inArray(
              topicPurgePendingTable.id,
              pending.map((row) => row.id)
            )
          )
          .run()
      })
      db.scheduleSpaceReclaim()
    }
    if (errors.length) throw new AggregateError(errors, 'Topic trace cleanup is pending')
  })
}
