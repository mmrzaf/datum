import { sql } from 'kysely'
import type { Executor } from './changeset.js'

export async function objectLabels(
  db: Executor,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<{ id: string; label: string }>`
    SELECT id, label FROM v_object_label
     WHERE id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
  `.execute(db)
  return new Map(rows.rows.map((row) => [row.id, row.label]))
}
