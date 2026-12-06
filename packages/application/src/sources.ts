import { sql } from 'kysely'
import type { ServiceContext } from './context'

/** Local reading state for resurfacing, not canonical knowledge. */
export async function markSourceOpened(
  context: ServiceContext,
  sourceId: string,
): Promise<boolean> {
  const row = await context.db
    .updateTable('sources')
    .set({ last_opened_at: sql`now()` })
    .where('id', '=', sourceId)
    .returning('id')
    .executeTakeFirst()
  return !!row
}
