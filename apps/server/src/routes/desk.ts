import { captureSource, stillDeciding } from '@datum/application'
import { clarificationAnswerSchema, type TrailResponse, trailQuerySchema } from '@datum/contracts'
import { refreshFoundationRunStats, reviseProposal } from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { parseBody, parseQuery, requireAuth, requireScope } from '../http'
import { queueInterpretation } from '../service'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'
import { clarificationsFor, trailEntries } from '../trail'

export function registerDeskRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/trail', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const query = parseQuery(trailQuerySchema, request)
    // Asked first: what is decided in between is then among the entries.
    const more = await stillDeciding(context.db)
    const entries = await trailEntries(context, {
      limit: query.limit,
      ...(query.before ? { before: query.before } : {}),
    })
    const openCount = await context.db
      .selectFrom('clarifications')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('status', '=', 'open')
      .executeTakeFirst()
    const response: TrailResponse = {
      entries,
      more,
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
