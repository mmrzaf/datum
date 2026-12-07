import {
  captureSource,
  getObjectDetail,
  loadObjectSummaries,
  markSourceOpened,
} from '@datum/application'
import {
  type CaptureResponse,
  captureRequestSchema,
  DatumError,
  type InterpretationAttemptSummary,
  proposalReviseRequestSchema,
  proposalUpdateRequestSchema,
} from '@datum/contracts'
import {
  approveProposal,
  getProposal,
  listProposals,
  pruneInvalidProposal,
  rejectProposal,
  reviseProposal,
  updateProposal,
} from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { idempotencyKey, parseBody, requireAuth, requireScope, requireWrite } from '../http'
import { queueInterpretation } from '../service'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

export function registerCaptureRoutes(app: FastifyInstance, services: ServerServices): void {
  app.post('/api/captures', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(captureRequestSchema, request)
    const key = idempotencyKey(request)
    const captured = await captureSource(context, {
      ...body,
      idempotencyKey: key,
    })
    await afterWrite(services, [captured.sourceId])
    let attemptId: string | undefined
    let foundationRunId: string | undefined
    let notice: string | undefined
    let interpretation: CaptureResponse['interpretation'] = 'none'
    if (body.interpret && !captured.idempotentReplay) {
      const queued = await queueInterpretation(services, context, captured.sourceRevisionId)
      if (queued.foundationRunId) foundationRunId = queued.foundationRunId
      if (queued.attemptId) {
        attemptId = queued.attemptId
        interpretation = 'queued'
      } else if (queued.foundationRunId && queued.status === 'queued') {
        interpretation = 'foundation'
      } else {
        interpretation = 'disabled'
      }
      if (queued.notice) notice = queued.notice
    }
    return {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      changesetId: captured.changesetId,
      threadId: captured.threadId,
      ...(attemptId ? { attemptId } : {}),
      ...(foundationRunId ? { foundationRunId } : {}),
      ...(notice ? { notice } : {}),
      interpretation,
    } satisfies CaptureResponse
  })

  app.post('/api/sources/:id/interpret', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const source = await context.db
      .selectFrom('sources')
      .select(['current_revision'])
      .where('id', '=', params.id)
      .executeTakeFirst()
    if (!source) throw new DatumError('NOT_FOUND', 'Capture not found')
    const revision = await context.db
      .selectFrom('source_revisions')
      .select('id')
      .where('source_id', '=', params.id)
      .where('revision', '=', source.current_revision)
      .executeTakeFirst()
    if (!revision) throw new DatumError('NOT_FOUND', 'Capture revision not found')
    const queued = await queueInterpretation(services, context, revision.id)
    return queued
  })

  app.get('/api/attempts/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const row = await sql<{
      id: string
      source_revision_id: string
      source_id: string
      status: InterpretationAttemptSummary['status']
      provider: string | null
      model: string | null
      started_at: Date | null
      completed_at: Date | null
      error_code: string | null
      error_message: string | null
      proposal_id: string | null
    }>`
      SELECT ia.id, ia.source_revision_id, sr.source_id, ia.status, ia.provider, ia.model,
             ia.started_at, ia.completed_at, ia.error_code, ia.error_message, ia.proposal_id
        FROM interpretation_attempts ia
        JOIN source_revisions sr ON sr.id = ia.source_revision_id
       WHERE ia.id = ${params.id}
    `.execute(context.db)
    const attempt = row.rows[0]
    if (!attempt) throw new DatumError('NOT_FOUND', 'Interpretation attempt not found')
    return {
      id: attempt.id,
      sourceId: attempt.source_id,
      status: attempt.status,
      provider: attempt.provider,
      model: attempt.model,
      startedAt: attempt.started_at?.toISOString() ?? null,
      completedAt: attempt.completed_at?.toISOString() ?? null,
      errorCode: attempt.error_code,
      errorMessage: attempt.error_message,
      proposalId: attempt.proposal_id,
    } satisfies InterpretationAttemptSummary
  })

  app.post('/api/attempts/:id/cancel', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const cancelled = await services.jobs.cancel({ dedupeKey: `interpret:${params.id}` })
    const updated = await context.db
      .updateTable('interpretation_attempts')
      .set({
        status: 'cancelled',
        completed_at: sql`now()`,
        error_code: 'AI_CANCELLED',
        error_message: 'Cancelled by the owner',
      })
      .where('id', '=', params.id)
      .where('status', 'in', ['pending', 'running'])
      .executeTakeFirst()
    if (!cancelled && Number(updated.numUpdatedRows) === 0) {
      throw new DatumError('CONFLICT', 'The attempt is no longer pending')
    }
    return { ok: true }
  })

  app.get('/api/proposals', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return listProposals(context)
  })

  app.get('/api/proposals/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const proposal = await getProposal(context, params.id)
    if (!proposal) throw new DatumError('NOT_FOUND', 'Proposal not found')
    return proposal
  })

  app.put('/api/proposals/:id', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(proposalUpdateRequestSchema, request)
    return updateProposal(context, params.id, body)
  })

  app.post('/api/proposals/:id/revise', async (request, reply) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(proposalReviseRequestSchema, request)
    if (!services.provider) throw new DatumError('AI_UNAVAILABLE', 'No model is configured')
    // A correction is one model rewrite with at most one retry. Cap the whole request so a
    // dropped connection or a stalled model cannot leave it open indefinitely.
    const timeoutMs = Math.min(services.config.ai.timeoutMs * 2 + 5_000, 300_000)
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const socket = request.raw.socket
    const cancelOnDisconnect = () => {
      if (!reply.raw.writableEnded) controller.abort()
    }
    socket?.once('close', cancelOnDisconnect)
    try {
      return await reviseProposal(context, services.provider, params.id, body.instruction, {
        signal: controller.signal,
      })
    } catch (error) {
      if (timedOut) {
        throw new DatumError(
          'AI_TIMEOUT',
          'The correction took too long. Nothing changed; try again or remove the invalid items.',
          { status: 503 },
        )
      }
      throw error
    } finally {
      clearTimeout(timer)
      socket?.off('close', cancelOnDisconnect)
    }
  })

  app.post('/api/proposals/:id/prune-invalid', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    return pruneInvalidProposal(context, params.id)
  })

  app.post('/api/proposals/:id/approve', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const result = await approveProposal(context, params.id)
    await afterWrite(
      services,
      result.affectedObjects.map((object) => object.id),
    )
    return result
  })

  app.post('/api/proposals/:id/reject', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = (request.body ?? {}) as { note?: string }
    await rejectProposal(context, params.id, body.note)
    return { ok: true }
  })

  app.get('/api/sources', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const limit = Math.min(Number((request.query as { limit?: string }).limit ?? 20), 100)
    const rows = await context.db
      .selectFrom('sources')
      .select('id')
      .orderBy('created_at', 'desc')
      .limit(limit)
      .execute()
    const summaries = await loadObjectSummaries(
      context.db,
      rows.map((row) => row.id),
    )
    return rows
      .map((row) => summaries.get(row.id))
      .filter((item): item is NonNullable<typeof item> => !!item)
  })

  app.get('/api/sources/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const detail = await getObjectDetail(context, params.id)
    if (!detail) throw new DatumError('NOT_FOUND', 'Capture not found')
    return detail
  })

  // Reading state is local UI metadata, not canonical knowledge. It never
  // changes the source or its interpretation; it only softens resurfacing.
  app.post('/api/sources/:id/opened', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const opened = await markSourceOpened(context, params.id)
    if (!opened) throw new DatumError('NOT_FOUND', 'Capture not found')
    return { ok: true }
  })
}
