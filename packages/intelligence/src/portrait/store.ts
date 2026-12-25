import type { Executor, ServiceContext } from '@datum/application'
import type { PortraitLine, PortraitTheme } from '@datum/contracts'
import { sql } from 'kysely'

/** The lines Datum stands by, each with the owner's words it rests on. */
export async function portraitLines(db: Executor): Promise<PortraitLine[]> {
  const rows = await sql<{
    id: string
    theme: PortraitTheme
    content: string
    updated_at: Date
    evidence: Array<{ sourceId: string; quote: string; at: string }>
  }>`
    SELECT l.id, l.theme, l.content, l.updated_at,
           (SELECT json_agg(json_build_object('sourceId', q.source_id, 'quote', q.quote, 'at', q.at)
                            ORDER BY q.at DESC)
              FROM (SELECT sr.source_id, e.quote,
                           COALESCE((sr.metadata->>'recordedAt')::timestamptz, sr.created_at) AS at
                      FROM portrait_evidence e
                      JOIN source_revisions sr ON sr.id = e.source_revision_id
                     WHERE e.line_id = l.id) q) AS evidence
      FROM portrait_lines l
     WHERE l.state = 'current'
       AND EXISTS (SELECT 1 FROM portrait_evidence e WHERE e.line_id = l.id)
     ORDER BY l.ordinal, l.created_at
  `.execute(db)
  return rows.rows.map((row) => ({
    id: row.id,
    theme: row.theme,
    text: row.content,
    evidence: row.evidence.map((item) => ({ ...item, at: new Date(item.at).toISOString() })),
    updatedAt: new Date(row.updated_at).toISOString(),
  }))
}

/** What the owner said is not so. Datum never writes it again. */
export async function rejectedLines(db: Executor): Promise<string[]> {
  const rows = await db
    .selectFrom('portrait_lines')
    .select('content')
    .where('state', '=', 'rejected')
    .orderBy('updated_at', 'desc')
    .limit(60)
    .execute()
  return rows.map((row) => row.content)
}

export async function rejectPortraitLine(context: ServiceContext, id: string): Promise<boolean> {
  const row = await context.db
    .updateTable('portrait_lines')
    .set({ state: 'rejected', updated_at: sql`now()` })
    .where('id', '=', id)
    .where('state', '=', 'current')
    .returning('id')
    .executeTakeFirst()
  return !!row
}

export interface PortraitProgress {
  readThrough: string
  unread: number
  updatedAt: Date | null
}

/** How many notes the owner has added since the portrait was last written. */
export async function portraitProgress(db: Executor): Promise<PortraitProgress> {
  const state = await db
    .selectFrom('portrait_state')
    .select(['read_through', 'updated_at'])
    .executeTakeFirst()
  const readThrough = String(state?.read_through ?? '0')
  const unread = await sql<{ count: string }>`
    SELECT count(*)::text AS count
      FROM sources s
      JOIN changesets c ON c.id = s.created_changeset_id
     WHERE s.kind IN ('capture', 'observation') AND c.committed_seq > ${readThrough}::bigint
  `.execute(db)
  return {
    readThrough,
    unread: Number(unread.rows[0]?.count ?? '0'),
    updatedAt: state ? (state.updated_at as unknown as Date) : null,
  }
}
