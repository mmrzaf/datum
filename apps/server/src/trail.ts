import type { ServiceContext } from '@datum/application'
import type { ClarificationView, NoteOutcome, TrailEntry } from '@datum/contracts'
import type { Database } from '@datum/database'
import { autoAppliedCounts } from '@datum/intelligence'
import { type Kysely, sql } from 'kysely'

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function excerpt(text: string | null): string {
  const compact = (text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > 700 ? `${compact.slice(0, 699)}…` : compact
}

export async function clarificationsFor(
  db: Kysely<Database>,
  options: { sourceIds?: readonly string[]; status?: 'open' } = {},
): Promise<ClarificationView[]> {
  let query = db
    .selectFrom('clarifications as c')
    .innerJoin('sources as s', 's.id', 'c.source_id')
    .innerJoin('source_revisions as sr', 'sr.id', 'c.source_revision_id')
    .select([
      'c.id',
      'c.source_id',
      's.title as source_title',
      'sr.content_text',
      'c.question',
      'c.rationale',
      'c.candidates',
      'c.status',
      'c.answer',
      'c.answer_source_id',
      sql<string>`c.created_at::text`.as('created_at'),
      sql<string | null>`c.answered_at::text`.as('answered_at'),
    ])
    .orderBy('c.created_at', 'desc')
    .limit(200)
  if (options.status) query = query.where('c.status', '=', options.status)
  if (options.sourceIds?.length) {
    query = query.where('c.source_id', 'in', [...options.sourceIds])
  }
  const rows = await query.execute()
  return rows.map((row) => {
    const candidates = parseJson(row.candidates)
    return {
      id: row.id,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      sourceExcerpt: excerpt(row.content_text),
      question: row.question,
      rationale: row.rationale,
      candidates: Array.isArray(candidates)
        ? candidates.filter((item): item is string => typeof item === 'string')
        : [],
      status: row.status,
      answer: row.answer,
      answerSourceId: row.answer_source_id,
      createdAt: new Date(row.created_at).toISOString(),
      answeredAt: row.answered_at ? new Date(row.answered_at).toISOString() : null,
    }
  })
}

interface TrailRow {
  id: string
  title: string
  created_at: Date
  thread_id: string | null
  thread_size: string
  context_object_ids: string[] | null
  content_text: string | null
  attempt_id: string | null
  attempt_status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  attempt_error: string | null
  attempt_code: string | null
  attempt_proposal_id: string | null
  proposal_id: string | null
  proposal_status: 'pending' | 'approved' | 'rejected' | 'superseded'
  extraction: unknown
  review: unknown
  auto_integrated: unknown
}

/** Notes with what has become of each since: how far reading got and what it understood. */
export async function trailEntries(
  context: ServiceContext,
  options: { limit: number; before?: string } | { sourceIds: readonly string[] },
): Promise<TrailEntry[]> {
  const rows = await sql<TrailRow>`
    SELECT s.id, s.title, s.created_at, s.thread_id,
           (SELECT count(*)::text FROM sources thread_source
             WHERE thread_source.thread_id = s.thread_id) AS thread_size,
           s.context_object_ids,
           sr.content_text,
           ia.id AS attempt_id, ia.status AS attempt_status,
           ia.error_message AS attempt_error, ia.error_code AS attempt_code, ia.proposal_id AS attempt_proposal_id,
           p.id AS proposal_id, p.status AS proposal_status,
           p.extraction, p.review, p.auto_integrated
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
      LEFT JOIN LATERAL (
        SELECT id, status, error_message, error_code, proposal_id
          FROM interpretation_attempts
         WHERE source_revision_id = sr.id
         ORDER BY created_at DESC
         LIMIT 1
      ) ia ON true
      LEFT JOIN proposals p ON p.id = ia.proposal_id
     WHERE ${
       'sourceIds' in options
         ? sql`s.id = ANY(${sql`${[...options.sourceIds]}::uuid[]`})`
         : options.before
           ? sql`(s.created_at, s.id) < (SELECT created_at, id FROM sources WHERE id = ${options.before})`
           : sql`true`
     }
     ORDER BY s.created_at DESC, s.id DESC
     ${'sourceIds' in options ? sql`` : sql`LIMIT ${options.limit}`}
  `.execute(context.db)
  const sourceIds = rows.rows.map((row) => row.id)
  if (!sourceIds.length) return []
  const [clarifications, touched, outcomes] = await Promise.all([
    clarificationsFor(context.db, { sourceIds, status: 'open' }),
    touchedBySource(context, sourceIds),
    outcomesBySource(context, sourceIds),
  ])
  const bySource = new Map<string, ClarificationView[]>()
  for (const clarification of clarifications) {
    const list = bySource.get(clarification.sourceId) ?? []
    list.push(clarification)
    bySource.set(clarification.sourceId, list)
  }
  return rows.rows.map((row) => {
    const open = bySource.get(row.id) ?? []
    const extraction = parseJson(row.extraction) as {
      entities?: unknown[]
      relations?: unknown[]
      claims?: unknown[]
      updates?: unknown[]
      unresolved?: unknown[]
      warnings?: unknown[]
    } | null
    const review = parseJson(row.review) as {
      requiresReview?: boolean
      reasons?: string[]
      autoApplying?: boolean
    } | null
    const auto = autoAppliedCounts(row.auto_integrated)
    const proposal = row.proposal_id
      ? {
          id: row.proposal_id,
          status: row.proposal_status,
          summary: '',
          entityCount: extraction?.entities?.length ?? 0,
          relationCount: extraction?.relations?.length ?? 0,
          claimCount: extraction?.claims?.length ?? 0,
          updateCount: extraction?.updates?.length ?? 0,
          unresolvedCount: extraction?.unresolved?.length ?? 0,
          requiresReview: review?.requiresReview ?? row.proposal_status === 'pending',
          reviewReasons: Array.isArray(review?.reasons) ? review?.reasons : [],
          warningCount: Array.isArray(extraction?.warnings) ? extraction.warnings.length : 0,
          autoApplied: auto ?? null,
        }
      : null
    const attempt = row.attempt_id
      ? {
          id: row.attempt_id,
          status: row.attempt_status as
            | 'pending'
            | 'running'
            | 'completed'
            | 'failed'
            | 'cancelled',
          errorMessage: row.attempt_error,
          proposalId: row.attempt_proposal_id,
        }
      : null
    let state: TrailEntry['state'] = 'saved'
    if (attempt?.status === 'failed' || attempt?.status === 'cancelled') state = 'failed'
    else if (attempt?.status === 'pending' && row.attempt_code) state = 'waiting'
    else if (
      attempt?.status === 'pending' ||
      attempt?.status === 'running' ||
      (proposal?.status === 'pending' && review?.autoApplying)
    )
      state = 'reading'
    else if (open.length > 0) state = 'clarify'
    else if (proposal?.status === 'pending') state = 'review'
    else if (proposal?.status === 'approved') state = 'understood'
    else if (attempt?.status === 'completed') state = 'quiet'
    return {
      source: {
        id: row.id,
        title: row.title,
        excerpt: excerpt(row.content_text),
        createdAt: new Date(row.created_at).toISOString(),
        threadId: row.thread_id,
        threadSize: Number(row.thread_size ?? '1'),
        contextObjectIds: row.context_object_ids ?? [],
      },
      state,
      attempt,
      proposal,
      clarifications: open,
      touched: touched.get(row.id) ?? [],
      outcomes: outcomes.get(row.id) ?? [],
    }
  })
}

/** The people and things each note supports something about, the owner aside. */
async function touchedBySource(
  context: ServiceContext,
  sourceIds: readonly string[],
): Promise<Map<string, TrailEntry['touched']>> {
  const rows = await sql<{ source_id: string; id: string; label: string }>`
    WITH stated AS (
      SELECT sr.source_id, p.subject_id, p.relation_revision_id
        FROM evidence e
        JOIN source_revisions sr ON sr.id = e.source_revision_id
        JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
        JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
        JOIN propositions p ON p.id = ar.proposition_id
       WHERE sr.source_id = ANY(${sql`${[...sourceIds]}::uuid[]`}) AND ar.status <> 'retracted'
    ), items AS (
      SELECT source_id, subject_id AS id FROM stated
      UNION
      SELECT stated.source_id, rp.object_id
        FROM stated
        JOIN relation_participants rp ON rp.relation_revision_id = stated.relation_revision_id
    )
    SELECT items.source_id, items.id, vol.label
      FROM items
      JOIN entities ent ON ent.id = items.id
      JOIN v_object_label vol ON vol.id = items.id
     WHERE items.id <> ${context.ownerEntityId}
     ORDER BY vol.label
  `.execute(context.db)
  const result = new Map<string, TrailEntry['touched']>()
  for (const row of rows.rows) {
    const list = result.get(row.source_id) ?? []
    list.push({ id: row.id, label: row.label })
    result.set(row.source_id, list)
  }
  return result
}

const OUTCOMES: Record<string, NoteOutcome['kind']> = {
  'core.completed_at': 'done',
  'core.cancelled_at': 'dropped',
  'core.settled': 'paid',
  'core.payment': 'paid',
  'core.due': 'due',
}

/** What each note settled or dated, in the owner's own name. */
async function outcomesBySource(
  context: ServiceContext,
  sourceIds: readonly string[],
): Promise<Map<string, NoteOutcome[]>> {
  const rows = await sql<{ source_id: string; key: string; date: string | null }>`
    SELECT DISTINCT sr.source_id, d.key, v.payload->>'value' AS date
      FROM evidence e
      JOIN source_revisions sr ON sr.id = e.source_revision_id
      JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
      JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
      JOIN propositions p ON p.id = ar.proposition_id
      JOIN definitions d ON d.id = p.definition_id
      LEFT JOIN "values" v ON v.id = p.value_id
     WHERE sr.source_id = ANY(${sql`${[...sourceIds]}::uuid[]`})
       AND ar.status = 'accepted' AND ar.polarity = 'positive'
       AND d.key = ANY(${sql`${Object.keys(OUTCOMES)}::text[]`})
     ORDER BY d.key, date
  `.execute(context.db)
  const result = new Map<string, NoteOutcome[]>()
  for (const row of rows.rows) {
    const kind = OUTCOMES[row.key]
    if (!kind) continue
    const list = result.get(row.source_id) ?? []
    list.push({ kind, date: kind === 'due' ? row.date : null })
    result.set(row.source_id, list)
  }
  return result
}
