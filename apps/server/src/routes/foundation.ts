import { captureSource } from '@datum/application'
import {
  DatumError,
  type FoundationResponse,
  type FoundationRunListResponse,
  foundationReprocessRequestSchema,
  foundationRequestSchema,
} from '@datum/contracts'
import {
  createFoundationRun,
  findFoundationRunBySource,
  foundationRunDetail,
  foundationRunSummary,
  listFoundationRuns,
  loadFoundationRun,
  validateFoundationRoster,
} from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { idempotencyKey, parseBody, requireAuth, requireScope, requireWrite } from '../http'
import { queueFoundationRun } from '../service'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

async function runOrThrow(context: Parameters<typeof listFoundationRuns>[0], id: string) {
  const run = await loadFoundationRun(context, id)
  if (!run) throw new DatumError('NOT_FOUND', 'Foundation reading not found')
  return run
}

export function registerFoundationRoutes(app: FastifyInstance, services: ServerServices): void {
  app.post('/api/foundations', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(foundationRequestSchema, request)
    if (body.roster) await validateFoundationRoster(context, body.roster)
    const key = idempotencyKey(request)
    const captured = await captureSource(context, {
      text: body.text,
      ...(body.title ? { title: body.title } : {}),
      sourceKind: 'document',
      interpret: false,
      ...(body.clientTimezone ? { clientTimezone: body.clientTimezone } : {}),
      ...(body.locale ? { locale: body.locale } : {}),
      ...(body.contextObjectIds?.length ? { contextObjectIds: body.contextObjectIds } : {}),
      idempotencyKey: key,
    })
    await afterWrite(services, [captured.sourceId])
    let run = await findFoundationRunBySource(context, captured.sourceRevisionId, 1)
    if (!run) {
      await createFoundationRun(context, {
        sourceId: captured.sourceId,
        sourceRevisionId: captured.sourceRevisionId,
        ...(body.title ? { title: body.title } : {}),
        provider: services.provider,
        ...(body.contextObjectIds?.length ? { contextObjectIds: body.contextObjectIds } : {}),
        ...(body.roster ? { roster: body.roster } : {}),
      })
      run = await findFoundationRunBySource(context, captured.sourceRevisionId, 1)
    }
    if (!run) throw new DatumError('INTERNAL', 'The foundation reading could not be created')
    if (
      services.provider &&
      (run.status === 'queued' || run.status === 'waiting_model' || run.status === 'failed')
    ) {
      await queueFoundationRun(services, context, run.id)
      run = (await loadFoundationRun(context, run.id)) ?? run
    }
    const summary = await foundationRunSummary(context, run)
    return {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      threadId: captured.threadId,
      runId: run.id,
      status: summary.status,
      segments: summary.progress.total,
    } satisfies FoundationResponse
  })

  app.get('/api/foundations', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return { runs: await listFoundationRuns(context, 40) } satisfies FoundationRunListResponse
  })

  app.get('/api/foundations/:id', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const run = await runOrThrow(context, params.id)
    return foundationRunDetail(context, run)
  })

  app.post('/api/foundations/:id/cancel', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const run = await runOrThrow(context, params.id)
    if (run.status === 'completed') {
      throw new DatumError('CONFLICT', 'This reading is already complete')
    }
    await services.jobs.cancel({ dedupeKey: `foundation:${run.id}` })
    await context.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('ingestion_segments')
        .set({
          status: 'cancelled',
          completed_at: sql`now()`,
          error_code: 'AI_CANCELLED',
          error_message: 'Cancelled by the owner. Resume to continue from the completed sections.',
          updated_at: sql`now()`,
        })
        .where('run_id', '=', run.id)
        .where('status', '=', 'extracting')
        .execute()
      await tx
        .updateTable('ingestion_runs')
        .set({
          status: 'cancelled',
          stage: 'cancelled',
          cancelled_at: sql`now()`,
          error_code: null,
          error_message: null,
          updated_at: sql`now()`,
        })
        .where('id', '=', run.id)
        .where('status', 'not in', ['completed', 'cancelled'])
        .execute()
    })
    const refreshed = await runOrThrow(context, run.id)
    return foundationRunDetail(context, refreshed)
  })

  app.post('/api/foundations/:id/resume', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const run = await runOrThrow(context, params.id)
    if (run.status === 'completed') {
      throw new DatumError('CONFLICT', 'This reading is already complete')
    }
    if (run.status === 'running' || run.status === 'queued') {
      return foundationRunDetail(context, run)
    }
    await context.db
      .updateTable('ingestion_segments')
      .set({
        status: 'pending',
        error_code: null,
        error_message: null,
        updated_at: sql`now()`,
      })
      .where('run_id', '=', run.id)
      .where('status', 'in', ['failed', 'cancelled'])
      .execute()
    await queueFoundationRun(services, context, run.id)
    const refreshed = await runOrThrow(context, run.id)
    return foundationRunDetail(context, refreshed)
  })

  app.post('/api/foundations/:id/reprocess', async (request) => {
    const auth = requireScope(request, 'propose')
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(foundationReprocessRequestSchema, request) ?? {}
    if (body.roster) await validateFoundationRoster(context, body.roster)
    const params = request.params as { id: string }
    const previous = await runOrThrow(context, params.id)
    if (previous.status === 'queued' || previous.status === 'running') {
      throw new DatumError(
        'CONFLICT',
        'Wait for the current reading to finish before re-reading this narrative',
      )
    }
    if (!services.provider) {
      throw new DatumError(
        'AI_UNAVAILABLE',
        'Re-reading needs the local model. The original and the previous reading are preserved.',
        { status: 503 },
      )
    }
    const created = await createFoundationRun(context, {
      sourceId: previous.source_id,
      sourceRevisionId: previous.source_revision_id,
      title: previous.title,
      provider: services.provider,
      settings: { reviewOnly: true },
      generation: previous.generation + 1,
      previousRunId: previous.id,
      ...(body.roster ? { roster: body.roster } : {}),
    })
    await queueFoundationRun(services, context, created.runId)
    const run = await runOrThrow(context, created.runId)
    return foundationRunDetail(context, run)
  })
}
