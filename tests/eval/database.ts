import type { Database } from '@datum/database'
import { type Kysely, sql } from 'kysely'
import pg from 'pg'

/**
 * The database an evaluation writes to: DATUM_EVAL_DATABASE_URL, or `fallback` on the local
 * development server. Anything whose name does not contain "eval" is refused, for the run empties it.
 */
export function evalDatabaseUrl(fallback: string): string {
  const explicit = process.env.DATUM_EVAL_DATABASE_URL
  const url = new URL(
    explicit ??
      process.env.DATABASE_URL ??
      'postgres://datum:datum_dev_password@127.0.0.1:55432/datum',
  )
  if (!explicit) {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw new Error(
        `DATABASE_URL points at ${url.hostname}; set DATUM_EVAL_DATABASE_URL to evaluate on a server that is not local`,
      )
    }
    url.pathname = `/${fallback}`
  }
  const name = url.pathname.replace(/^\//, '')
  if (!name.includes('eval')) {
    throw new Error(`Refusing to run the evaluation against database "${name}"`)
  }
  return url.toString()
}

export async function ensureDatabase(connectionString: string): Promise<void> {
  const url = new URL(connectionString)
  const name = url.pathname.replace(/^\//, '')
  url.pathname = '/postgres'
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`)
  } finally {
    await client.end()
  }
}

/**
 * Waits until the queue has nothing left to run, including retries and follow-up work. In the app
 * such work would wait for a model whose allowance is used up; an evaluation has to say so and end.
 */
export async function settled(db: Kysely<Database>, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs
  for (;;) {
    const open = await sql<{ count: string; limit: string | null }>`
      SELECT count(*)::text AS count,
             max(error_message) FILTER (WHERE error_code = 'AI_LIMIT') AS limit
        FROM jobs WHERE status IN ('queued', 'running')
    `.execute(db)
    const row = open.rows[0]
    if (row?.limit) throw new Error(`The model's allowance is used up. ${row.limit}`)
    if (row?.count === '0') return
    if (Date.now() > deadline) throw new Error('The job queue did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}
