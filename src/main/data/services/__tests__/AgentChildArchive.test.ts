import { randomUUID as uuid } from 'node:crypto'
import { resolve } from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { applyMigrations } from '@data/db/applyMigrations'
import { agentSessionTable } from '@data/db/schemas/agentSession'
import { agentSessionContextTable } from '@data/db/schemas/agentSessionContext'
import { agentSessionMessagePartTable } from '@data/db/schemas/agentSessionMessage'
import { agentWorkspaceTable } from '@data/db/schemas/agentWorkspace'

describe('child archive migration', () => {
  const dbh = setupTestDatabase({ beforeMigration: '0033_child_context_projection' })

  // Catches a schema upgrade losing existing message trees or inferring native ownership from old display content.
  it('migrates populated parent history without inventing child bindings', () => {
    const workspaceId = uuid()
    dbh.db
      .insert(agentWorkspaceTable)
      .values({ id: workspaceId, name: 'Work', type: 'user', path: '/test', orderKey: 'a0' })
      .run()
    const root = uuid()
    const contextId = uuid()
    const backendId = uuid()
    const messageId = uuid()
    dbh.sqlite
      .prepare(
        'INSERT INTO agent_session (id, workspace_id, name, order_key, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(root, workspaceId, 'Root', 'a0', 1, 1, 1)
    dbh.sqlite
      .prepare('INSERT INTO agent_runtime_backend (id, locator, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(backendId, JSON.stringify({ version: 1, kind: 'pi' }), 'bound', 1, 1)
    dbh.sqlite
      .prepare(
        'INSERT INTO agent_session_context (id, session_id, backend_id, native_thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(contextId, root, backendId, 'existing-thread', 1, 1)
    dbh.sqlite
      .prepare(`INSERT INTO agent_session_message (id, session_id, role, status, data, created_at, updated_at)
      VALUES (?, ?, 'assistant', 'success', ?, 1, 1)`)
      .run(messageId, root, JSON.stringify({ parts: [{ type: 'text', text: 'Legacy child display' }] }))
    const folder = resolve('migrations/sqlite-drizzle')
    applyMigrations(dbh.db, folder)
    expect(
      dbh.db
        .select()
        .from(agentSessionMessagePartTable)
        .where(eq(agentSessionMessagePartTable.messageId, messageId))
        .all()
        .map((row) => row.payload)
    ).toEqual([{ type: 'text', text: 'Legacy child display' }])
    expect(
      dbh.db.select().from(agentSessionContextTable).where(eq(agentSessionContextTable.id, contextId)).get()
    ).toMatchObject({ sessionId: root, parentContextId: null })
    expect(dbh.db.select().from(agentSessionTable).all()).toMatchObject([{ id: root, ownerSessionId: null }])
    expect(dbh.sqlite.pragma('foreign_key_check')).toEqual([])
  })
})
