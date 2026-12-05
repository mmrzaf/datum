import { Kysely, PostgresDialect, sql } from 'kysely'
import pg from 'pg'
import type { Database } from './schema.js'

// Keep exact numeric and bigint values as strings across the driver boundary.
pg.types.setTypeParser(20, (value: string) => value)
pg.types.setTypeParser(1700, (value: string) => value)
pg.types.setTypeParser(1082, (value: string) => value)

export interface DatabaseOptions {
  connectionString: string
  maxConnections?: number
  applicationName?: string
  statementTimeoutMs?: number
  queryTimeoutMs?: number
}

export interface DatabaseHandle {
  db: Kysely<Database>
  pool: pg.Pool
  close: () => Promise<void>
}

export function createDatabase(options: DatabaseOptions): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? 10,
    application_name: options.applicationName ?? 'datum',
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    query_timeout: options.queryTimeoutMs ?? 30_000,
    idleTimeoutMillis: 30_000,
    allowExitOnIdle: false,
  })
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  })
  return {
    db,
    pool,
    close: async () => {
      await db.destroy()
    },
  }
}

export async function pingDatabase(db: Kysely<Database>): Promise<number> {
  const start = performance.now()
  await sql`SELECT 1`.execute(db)
  return Math.round((performance.now() - start) * 10) / 10
}

/**
 * All changeset commits take this transaction-scoped advisory lock before
 * allocating their sequence number. The lock is released at commit, so commit
 * order and sequence order agree even under concurrent writes.
 */
export async function lockChangesetSequence(db: Kysely<Database>): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('datum.changeset'))`.execute(db)
}

export async function nextChangesetSeq(db: Kysely<Database>): Promise<string> {
  const result = await sql<{
    seq: string
  }>`SELECT nextval('datum_changeset_seq')::text AS seq`.execute(db)
  const seq = result.rows[0]?.seq
  if (!seq) throw new Error('Could not allocate a changeset sequence')
  return seq
}

export async function maxChangesetSeq(db: Kysely<Database>): Promise<string> {
  const result = await sql<{ seq: string | null }>`
    SELECT COALESCE(max(committed_seq), 0)::text AS seq FROM changesets
  `.execute(db)
  return result.rows[0]?.seq ?? '0'
}

export async function databaseNow(db: Kysely<Database>): Promise<Date> {
  const result = await sql<{ now: Date }>`SELECT now() AS now`.execute(db)
  return result.rows[0]?.now ?? new Date()
}
