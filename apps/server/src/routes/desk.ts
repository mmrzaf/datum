import { captureSource } from '@datum/application'
import {
  type ClarificationView,
  clarificationAnswerSchema,
  type TrailEntry,
  type TrailResponse,
} from '@datum/contracts'
import type { Database } from '@datum/database'
import { refreshFoundationRunStats, reviseProposal } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { type Kysely, sql } from 'kysely'
import { parseBody, requireAuth, requireScope } from '../http'
import { queueInterpretation } from '../service'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function excerpt(text: string | null): string {
  const compact = (text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > 700 ? `${compact.slice(0, 699)}…` : compact
}

async function clarificationsFor(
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
  attempt_proposal_id: string | null
  proposal_id: string | null
  proposal_status: 'pending' | 'approved' | 'rejected' | 'superseded'
  extraction: unknown
  review: unknown
  auto_integrated: unknown
}

export function registerDeskRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/trail', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const limit = Math.min(
      Math.max(Number((request.query as { limit?: string }).limit ?? 24), 1),
      60,
    )
    const rows = await sql<TrailRow>`
      SELECT s.id, s.title, s.created_at, s.thread_id,
             (SELECT count(*)::text FROM sources thread_source
               WHERE thread_source.thread_id = s.thread_id) AS thread_size,
             s.context_object_ids,
             sr.content_text,
             ia.id AS attempt_id, ia.status AS attempt_status,
             ia.error_message AS attempt_error, ia.proposal_id AS attempt_proposal_id,
             p.id AS proposal_id, p.status AS proposal_status,
             p.extraction, p.review, p.auto_integrated
        FROM sources s
        JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
        LEFT JOIN LATERAL (
          SELECT id, status, error_message, proposal_id
            FROM interpretation_attempts
           WHERE source_revision_id = sr.id
           ORDER BY created_at DESC
           LIMIT 1
        ) ia ON true
        LEFT JOIN proposals p ON p.id = ia.proposal_id
       ORDER BY s.created_at DESC
       LIMIT ${limit}
    `.execute(context.db)
    const sourceIds = rows.rows.map((row) => row.id)
    const clarifications = await clarificationsFor(context.db, { sourceIds, status: 'open' })
    const bySource = new Map<string, ClarificationView[]>()
    for (const clarification of clarifications) {
      const list = bySource.get(clarification.sourceId) ?? []
      list.push(clarification)
      bySource.set(clarification.sourceId, list)
    }
    const entries: TrailEntry[] = rows.rows.map((row) => {
      const open = bySource.get(row.id) ?? []
      const extraction = parseJson(row.extraction) as {
        entities?: unknown[]
        relations?: unknown[]
        claims?: unknown[]
        unresolved?: unknown[]
        warnings?: unknown[]
      } | null
      const review = parseJson(row.review) as {
        requiresReview?: boolean
        reasons?: string[]
      } | null
      const auto = parseJson(row.auto_integrated) as {
        entities?: number
        relations?: number
        claims?: number
      } | null
      const proposal = row.proposal_id
        ? {
            id: row.proposal_id,
            status: row.proposal_status,
            summary: '',
            entityCount: extraction?.entities?.length ?? 0,
            relationCount: extraction?.relations?.length ?? 0,
            claimCount: extraction?.claims?.length ?? 0,
            unresolvedCount: extraction?.unresolved?.length ?? 0,
            requiresReview: review?.requiresReview ?? row.proposal_status === 'pending',
            reviewReasons: Array.isArray(review?.reasons) ? review?.reasons : [],
            warningCount: Array.isArray(extraction?.warnings) ? extraction.warnings.length : 0,
            autoApplied: auto
              ? {
                  entities: Number(auto.entities ?? 0),
                  relations: Number(auto.relations ?? 0),
                  claims: Number(auto.claims ?? 0),
                }
              : null,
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
      else if (attempt?.status === 'pending' || attempt?.status === 'running') state = 'reading'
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
      }
    })
    const openCount = await context.db
      .selectFrom('clarifications')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('status', '=', 'open')
      .executeTakeFirst()
    const response: TrailResponse = {
      entries,
      counts: {
        openClarifications: Number(openCount?.count ?? '0'),
        reading: entries.filter((entry) => entry.state === 'reading').length,
        failed: entries.filter((entry) => entry.state === 'failed').length,
      },
    }
    return response
  })

  app.get('/api/clarifications', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const status = (request.query as { status?: string }).status
    return clarificationsFor(context.db, status === 'all' ? {} : { status: 'open' })
  })

  app.post('/api/clarifications/:id/answer', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(clarificationAnswerSchema, request)
    const clarification = await sql<{
      id: string
      source_id: string
      status: string
      question: string
      thread_id: string | null
      ingestion_run_id: string | null
    }>`
      SELECT c.id, c.source_id, c.status, c.question, s.thread_id, c.ingestion_run_id
        FROM clarifications c
        JOIN sources s ON s.id = c.source_id
       WHERE c.id = ${params.id}
    `.execute(context.db)
    const row = clarification.rows[0]
    if (!row) {
      const error = new Error('Clarification not found')
      Object.assign(error, { code: 'NOT_FOUND' })
      throw error
    }
    if (row.status !== 'open') {
      const error = new Error('This clarification is no longer open')
      Object.assign(error, { code: 'CONFLICT' })
      throw error
    }
    // An answer corrects the finding it was asked about. It is not a new note, so it
    // never becomes a finding of its own or raises more questions.
    const open = await sql<{ id: string }>`
      SELECT p.id
        FROM proposals p
        JOIN source_revisions sr ON sr.id = p.source_revision_id
       WHERE sr.source_id = ${row.source_id} AND p.status = 'pending'
       ORDER BY p.created_at DESC
       LIMIT 1
    `.execute(context.db)
    const pending = open.rows[0]
    if (pending && services.provider) {
      await reviseProposal(
        context,
        services.provider,
        pending.id,
        `Question: ${row.question}\nAnswer: ${body.answer}`,
      )
      await context.db
        .updateTable('clarifications')
        .set({ status: 'answered', answer: body.answer, answered_at: sql`now()` })
        .where('id', '=', row.id)
        .where('status', '=', 'open')
        .execute()
      if (row.ingestion_run_id) {
        await refreshFoundationRunStats(context, row.ingestion_run_id).catch(() => undefined)
      }
      return { clarificationId: row.id, sourceId: row.source_id, interpretation: 'none' as const }
    }
    const captured = await captureSource(context, {
      text: body.answer,
      title: `Answer: ${row.question.slice(0, 120)}`,
      sourceKind: 'observation',
      interpret: true,
      idempotencyKey: `clarification:${row.id}:answer`,
      ...(row.thread_id ? { threadId: row.thread_id } : {}),
      contextObjectIds: [row.source_id],
    })
    await afterWrite(services, [captured.sourceId])
    const updated = await context.db
      .updateTable('clarifications')
      .set({
        status: 'answered',
        answer: body.answer,
        answer_source_id: captured.sourceId,
        answered_at: sql`now()`,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'open')
      .executeTakeFirst()
    if (Number(updated.numUpdatedRows) === 0) {
      const current = await context.db
        .selectFrom('clarifications')
        .select(['status', 'answer_source_id'])
        .where('id', '=', row.id)
        .executeTakeFirst()
      if (current?.status === 'answered' && current.answer_source_id === captured.sourceId) {
        return {
          clarificationId: row.id,
          sourceId: captured.sourceId,
          interpretation: 'none',
        }
      }
      const error = new Error('This clarification was answered elsewhere')
      Object.assign(error, { code: 'CONFLICT' })
      throw error
    }
    if (captured.idempotentReplay) {
      if (row.ingestion_run_id) {
        await refreshFoundationRunStats(context, row.ingestion_run_id).catch(() => undefined)
      }
      return {
        clarificationId: row.id,
        sourceId: captured.sourceId,
        interpretation: 'none',
      }
    }
    if (row.ingestion_run_id) {
      await refreshFoundationRunStats(context, row.ingestion_run_id).catch(() => undefined)
    }
    const queued = await queueInterpretation(services, context, captured.sourceRevisionId)
    return {
      clarificationId: row.id,
      sourceId: captured.sourceId,
      ...(queued.attemptId ? { attemptId: queued.attemptId } : {}),
      interpretation: queued.status,
    }
  })

  app.post('/api/clarifications/:id/skip', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const updated = await context.db
      .updateTable('clarifications')
      .set({ status: 'skipped' })
      .where('id', '=', params.id)
      .where('status', '=', 'open')
      .returning('ingestion_run_id')
      .executeTakeFirst()
    if (!updated) {
      const error = new Error('This clarification is no longer open')
      Object.assign(error, { code: 'CONFLICT' })
      throw error
    }
    if (updated.ingestion_run_id) {
      await refreshFoundationRunStats(context, updated.ingestion_run_id).catch(() => undefined)
    }
    return { ok: true }
  })
}
