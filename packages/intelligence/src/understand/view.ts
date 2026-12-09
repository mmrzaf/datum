import type { Executor } from '@datum/application'
import type { EvidenceView, PossibleConnection } from '@datum/contracts'
import type { DerivationsTable } from '@datum/database'
import type { Selectable } from 'kysely'
import { sql } from 'kysely'
import { labelsOf, namePair } from './rules'
import type { Conclusion } from './types'

/** How each conclusion reads to the owner, and the two it would connect. */
const SHAPES: Record<
  string,
  { headline: (names: Record<string, string>) => string; between: [string, string] }
> = {
  'core.colleague': {
    headline: (n) => `${pair(n.person, n.colleague)} were colleagues at ${n.organization}`,
    between: ['person', 'colleague'],
  },
  'core.classmate': {
    headline: (n) => `${pair(n.person, n.classmate)} studied together at ${n.institution}`,
    between: ['person', 'classmate'],
  },
  'core.knows': {
    headline: (n) => `${pair(n.subject, n.contact)} may know each other`,
    between: ['subject', 'contact'],
  },
  'core.part_of': {
    headline: (n) => `${n.part} is part of ${n.whole}`,
    between: ['part', 'whole'],
  },
}

function pair(first = 'Someone', second = 'someone'): string {
  return namePair(first, second)
}

type Row = Pick<
  Selectable<DerivationsTable>,
  'id' | 'kind' | 'label' | 'conclusion' | 'explanation' | 'participant_ids'
>

const COLUMNS = ['id', 'kind', 'label', 'conclusion', 'explanation', 'participant_ids'] as const

function open(db: Executor) {
  return db
    .selectFrom('derivations')
    .where('state', '=', 'current')
    .where((eb) =>
      eb.or([eb('snoozed_until', 'is', null), eb('snoozed_until', '<', sql<Date>`now()`)]),
    )
}

/**
 * Open possible connections, strongest first: exact ones before judged ones. With `objectId`,
 * only those involving it. Postponed ones stay out of sight until their time is up.
 */
export async function listPossibleConnections(
  db: Executor,
  ownerId: string,
  options: { objectId?: string; limit: number },
): Promise<{ items: PossibleConnection[]; total: number }> {
  let query = open(db)
  if (options.objectId) {
    query = query.where(sql<boolean>`${options.objectId}::uuid = ANY(participant_ids)`)
  }
  const total = Number(
    (await query.select((eb) => eb.fn.countAll<string>().as('count')).executeTakeFirst())?.count ??
      0,
  )
  const rows = await query
    .select(COLUMNS)
    .orderBy(sql`kind = 'rule'`, 'desc')
    .orderBy('score', 'desc')
    .orderBy('conclusion_key')
    .limit(options.limit)
    .execute()
  return { items: await present(db, ownerId, rows), total }
}

/** Open possible connections whose two ends are both among `ids`, as lines for a drawing. */
export async function possibleConnectionsAmong(
  db: Executor,
  ownerId: string,
  ids: readonly string[],
): Promise<PossibleConnection[]> {
  if (!ids.length) return []
  const among = new Set(ids)
  const rows = await open(db)
    .where(
      sql<boolean>`participant_ids && ${sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`))}]`}`,
    )
    .select(COLUMNS)
    .orderBy('conclusion_key')
    .execute()
  const inside = rows.filter((row) => {
    const shape = SHAPES[conclusionOf(row).type]
    const roles = conclusionOf(row).roles
    return !!shape && shape.between.every((role) => among.has(roles[role] ?? ''))
  })
  return present(db, ownerId, inside)
}

function conclusionOf(row: Row): Conclusion {
  return (typeof row.conclusion === 'string'
    ? JSON.parse(row.conclusion)
    : row.conclusion) as unknown as Conclusion
}

async function present(db: Executor, ownerId: string, rows: Row[]): Promise<PossibleConnection[]> {
  if (!rows.length) return []
  const labels = await labelsOf(
    db,
    rows.flatMap((row) => row.participant_ids),
    ownerId,
  )
  const because = await premiseEvidence(
    db,
    rows.map((row) => row.id),
  )
  return rows.map((row) => {
    const conclusion = conclusionOf(row)
    const [first = '', second = ''] = (SHAPES[conclusion.type]?.between ?? []).map(
      (role) => conclusion.roles[role] ?? '',
    )
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      headline: headline(conclusion, labels),
      explanation: row.explanation,
      participants: row.participant_ids.map((id) => ({ id, label: labels.get(id) ?? 'Someone' })),
      between: [first, second] as [string, string],
      because: because.get(row.id) ?? [],
    }
  })
}

function headline(conclusion: Conclusion, labels: Map<string, string>): string {
  const names = Object.fromEntries(
    Object.entries(conclusion.roles).map(([role, id]) => [role, labels.get(id) ?? 'someone']),
  )
  return (
    SHAPES[conclusion.type]?.headline(names) ??
    `${Object.values(names).join(', ')} may be connected`
  )
}

async function premiseEvidence(
  db: Executor,
  derivationIds: readonly string[],
): Promise<Map<string, EvidenceView[]>> {
  const rows = await sql<{
    derivation_id: string
    id: string
    assertion_id: string
    source_id: string
    source_title: string
    source_revision_id: string
    excerpt: string
    start_offset: number | null
    end_offset: number | null
    relation: string
    created_at: Date
  }>`
    SELECT dp.derivation_id, e.id, ar.assertion_id, s.id AS source_id, s.title AS source_title,
           sr.id AS source_revision_id, e.excerpt, e.start_offset, e.end_offset, e.relation, e.created_at
      FROM derivation_premises dp
      JOIN assertion_revisions ar ON ar.id = dp.assertion_revision_id
      JOIN evidence e ON e.assertion_revision_id = ar.id
      JOIN source_revisions sr ON sr.id = e.source_revision_id
      JOIN sources s ON s.id = sr.source_id
     WHERE dp.derivation_id IN (${sql.join(derivationIds.map((id) => sql`${id}::uuid`))})
     ORDER BY e.created_at, e.id
  `.execute(db)
  const map = new Map<string, EvidenceView[]>()
  for (const row of rows.rows) {
    const list = map.get(row.derivation_id) ?? []
    if (list.some((item) => item.excerpt === row.excerpt)) continue
    list.push({
      id: row.id,
      assertionId: row.assertion_id,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      sourceRevisionId: row.source_revision_id,
      excerpt: row.excerpt,
      start: row.start_offset,
      end: row.end_offset,
      relation: row.relation,
      createdAt: new Date(row.created_at).toISOString(),
    })
    map.set(row.derivation_id, list)
  }
  return map
}
