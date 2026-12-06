import type { Database } from '@datum/database'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'

/**
 * Execute every read that contributes to one result inside a single
 * repeatable-read, read-only transaction. Catalog interpretation, scope,
 * rows, labels and evidence therefore agree on one MVCC snapshot instead of
 * observing concurrent commits independently.
 */
export async function withReadSnapshot<T>(
  db: Kysely<Database>,
  options: { statementTimeoutMs?: number },
  run: (tx: Kysely<Database>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`.execute(tx)
    if (options.statementTimeoutMs) {
      await sql`SELECT set_config('statement_timeout', ${String(options.statementTimeoutMs)}, true)`.execute(
        tx,
      )
    }
    return run(tx)
  })
}
