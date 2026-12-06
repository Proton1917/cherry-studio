import { sql } from 'drizzle-orm'
// The one sanctioned call site: this module is what wraps migrate() in the foreign-key
// handling that the ban points every other caller to.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'

import { loggerService } from '@logger'

import { CUSTOM_SQL_STATEMENTS } from './customSqls'
import { repairLegacyAgentSessionTrees } from './repairLegacyAgentSessionTrees'
import type { DbType } from './types'

const logger = loggerService.withContext('applyMigrations')

/**
 * Apply drizzle migrations, then the custom SQL drizzle cannot manage
 * (FTS5 virtual tables, triggers — all idempotent, see customSqls.ts).
 *
 * Pure function over an injected connection so all three consumers share one
 * migration path: DbService.onInit (live DB), the test harness (throwaway DB),
 * and the backup restore pipeline (detached work.sqlite migrate-forward).
 */
export function applyMigrations(db: DbType, migrationsFolder: string): void {
  repairLegacyAgentSessionTrees(db, migrationsFolder)

  // SQLite cannot alter a table constraint in place, so drizzle-kit compiles any
  // constraint / column-type change into a table recreate (CREATE __new_x →
  // INSERT SELECT → DROP x → RENAME) guarded by its own `PRAGMA foreign_keys=OFF`.
  // That guard never takes effect: drizzle-orm's migrator wraps every statement in
  // one transaction, and SQLite documents the pragma as a no-op inside one — so the
  // DROP fires every child's ON DELETE action and silently takes their rows with it.
  // Toggling enforcement here, outside the migrator's transaction, is the only place
  // it actually applies.
  const enforced = isForeignKeysEnforced(db)
  const beforeMigrationCount = countAppliedMigrations(db)
  db.run(sql.raw('PRAGMA foreign_keys = OFF'))
  try {
    migrate(db, { migrationsFolder })
  } finally {
    db.run(sql.raw(`PRAGMA foreign_keys = ${enforced ? 'ON' : 'OFF'}`))
  }
  const afterMigrationCount = countAppliedMigrations(db)

  // Only scan foreign keys when at least one migration ran on this connection.
  if (enforced && afterMigrationCount !== beforeMigrationCount) {
    const violations = db.all(sql.raw('PRAGMA foreign_key_check'))
    if (violations.length > 0) {
      logger.error('Migration left dangling foreign key references', { violations })
    }
  }

  applyCustomSqlStatements(db)
}

function countAppliedMigrations(db: DbType): number {
  const tableExists = db.all<{ ok?: number }>(
    sql.raw("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations' LIMIT 1")
  )
  if (tableExists.length === 0) return 0
  const rows = db.all<{ count?: number }>(sql.raw('SELECT count(*) AS count FROM "__drizzle_migrations"'))
  return Number(rows[0]?.count ?? 0)
}

function applyCustomSqlStatements(db: DbType): void {
  const existingDefinitions = new Set(
    db.all<{ sql: string }>(sql`SELECT sql FROM sqlite_schema WHERE type = 'trigger'`).map((row) => row.sql)
  )
  const triggersCurrent = CUSTOM_SQL_STATEMENTS.every(
    (statement) => !statement.startsWith('CREATE TRIGGER ') || existingDefinitions.has(statement)
  )
  for (const statement of CUSTOM_SQL_STATEMENTS) {
    if (triggersCurrent && (statement.startsWith('DROP TRIGGER ') || statement.startsWith('CREATE TRIGGER '))) continue
    db.run(sql.raw(statement))
  }
}

function isForeignKeysEnforced(db: DbType): boolean {
  const rows = db.all<{ foreign_keys?: number }>(sql.raw('PRAGMA foreign_keys'))
  return Number(rows[0]?.foreign_keys ?? 0) === 1
}
