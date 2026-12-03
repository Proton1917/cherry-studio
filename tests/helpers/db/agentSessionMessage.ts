import {
  agentSessionMessagePartTable,
  agentSessionMessageTable,
  type InsertAgentSessionMessageRow
} from '@data/db/schemas/agentSessionMessage'
import type { DbOrTx } from '@data/db/types'
import type { CherryMessagePart } from '@shared/data/types/message'

import { seedSessionRoot } from './messageTree'

export type AgentSessionMessageFixture = Omit<InsertAgentSessionMessageRow, 'data'> & {
  data: InsertAgentSessionMessageRow['data'] & { parts?: CherryMessagePart[] }
}

/**
 * Seeds agent-session messages the way production stores them: the container row plus its ordered
 * `agent_session_message_part` rows, with `searchable_text` derived from the parts.
 */
export function insertAgentSessionMessages(
  db: DbOrTx,
  fixtures: AgentSessionMessageFixture | readonly AgentSessionMessageFixture[]
): void {
  for (const fixture of ([] as AgentSessionMessageFixture[]).concat(fixtures)) {
    const { parts = [], ...data } = fixture.data
    const searchableText = parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
    const inserted = db
      .insert(agentSessionMessageTable)
      .values({
        ...fixture,
        parentId: fixture.parentId ?? seedSessionRoot(db, fixture.sessionId),
        data,
        searchableText
      })
      .returning({ id: agentSessionMessageTable.id, updatedAt: agentSessionMessageTable.updatedAt })
      .get()
    if (parts.length)
      db.insert(agentSessionMessagePartTable)
        .values(
          parts.map((payload, seq) => ({
            sessionId: fixture.sessionId,
            messageId: inserted.id,
            seq,
            type: payload.type,
            payload,
            createdAt: inserted.updatedAt,
            updatedAt: inserted.updatedAt
          }))
        )
        .run()
  }
}
