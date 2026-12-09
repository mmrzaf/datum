import type { ServiceContext } from '@datum/application'
import { getSetting } from '@datum/database'
import {
  interpretSource,
  reflect,
  refreshEmbeddings,
  runFoundation,
  understandChanges,
  understandingBehind,
} from '@datum/intelligence'
import { sql } from 'kysely'
import { JobCancelledError, JobInterruptedError } from './jobs'
import { afterWrite, loadServiceContext, type ServerServices } from './service-context'

/** Passes one understanding run makes before leaving later writes to the next run. */
const UNDERSTAND_ROUNDS = 5

export async function recoverInterruptedWork(services: ServerServices): Promise<void> {
  const db = services.database.db
  await services.jobs.recoverStale()

  await db
    .updateTable('interpretation_attempts')
    .set({ status: 'completed', completed_at: sql`now()`, error_code: null, error_message: null })
    .where('status', 'in', ['pending', 'running'])
    .where(
      sql<boolean>`EXISTS (SELECT 1 FROM proposals p WHERE p.attempt_id = interpretation_attempts.id)`,
    )
    .execute()

  await db
    .updateTable('ingestion_segments')
    .set({
      status: 'pending',
      updated_at: sql`now()`,
      error_code: null,
      error_message: null,
    })
    .where('status', '=', 'extracting')
    .execute()

  const attempts = await sql<{ id: string; source_revision_id: string }>`
    SELECT ia.id, ia.source_revision_id
      FROM interpretation_attempts ia
     WHERE ia.status IN ('pending', 'running')
       AND NOT EXISTS (
         SELECT 1 FROM jobs j
          WHERE j.dedupe_key = 'interpret:' || ia.id::text
            AND j.status IN ('queued', 'running')
       )
     ORDER BY ia.created_at
     LIMIT 100
  `.execute(db)
  for (const attempt of attempts.rows) {
    await services.jobs.enqueue({
      kind: 'interpret.source',
      dedupeKey: `interpret:${attempt.id}`,
      payload: { attemptId: attempt.id, sourceRevisionId: attempt.source_revision_id },
    })
  }

  const runs = await db
    .selectFrom('ingestion_runs')
    .select(['id', 'status'])
    .where((expression) =>
      expression.or([
        expression('status', 'in', ['queued', 'running']),
        expression.and([
          expression('status', '=', 'waiting_model'),
          expression.val(!!services.provider),
        ]),
      ]),
    )
    .execute()
  for (const run of runs) {
    if (!services.provider) {
      await db
        .updateTable('ingestion_runs')
        .set({
          status: 'waiting_model',
          stage: 'failed',
          error_code: 'AI_UNAVAILABLE',
          error_message:
            'The narrative is stored. Configure a local model, then resume this reading.',
          updated_at: sql`now()`,
        })
        .where('id', '=', run.id)
        .where('status', 'in', ['queued', 'running'])
        .execute()
      continue
    }
    await services.jobs.enqueue({
      kind: 'foundation.run',
      dedupeKey: `foundation:${run.id}`,
      payload: { runId: run.id },
    })
    await db
      .updateTable('ingestion_runs')
      .set({ status: 'queued', stage: 'queued', updated_at: sql`now()` })
      .where('id', '=', run.id)
      .where('status', 'in', ['queued', 'running', 'waiting_model'])
      .execute()
  }
}

export async function ownerContext(services: ServerServices): Promise<ServiceContext> {
  const ownerUserId = await getSetting<string>(services.database, 'owner_user_id')
  if (!ownerUserId) {
    const error = new Error('Datum has not been set up')
    Object.assign(error, { code: 'SETUP_REQUIRED' })
    throw error
  }
  return loadServiceContext(services, ownerUserId)
}

export function jobPayload<T>(job: { payload: unknown }): T {
  if (typeof job.payload === 'string') return JSON.parse(job.payload) as T
  return (job.payload ?? {}) as T
}

export function isInterrupted(signal: AbortSignal): boolean {
  return (signal.reason as { code?: string } | undefined)?.code === 'JOB_INTERRUPTED'
}

export function isCancelled(signal: AbortSignal): boolean {
  return (signal.reason as { code?: string } | undefined)?.code === 'JOB_CANCELLED'
}

export async function resetAttemptForRetry(
  services: ServerServices,
  attemptId: string,
  status: 'pending',
): Promise<void> {
  await services.database.db
    .updateTable('interpretation_attempts')
    .set({
      status,
      completed_at: null,
      error_code: null,
      error_message: null,
    })
    .where('id', '=', attemptId)
    .where('status', 'in', ['failed', 'running', 'pending'])
    .execute()
}

export async function resetFoundationForRetry(
  services: ServerServices,
  runId: string,
  status: 'queued' | 'cancelled',
): Promise<void> {
  await services.database.db.transaction().execute(async (tx) => {
    if (status === 'queued') {
      await tx
        .updateTable('ingestion_segments')
        .set({
          status: 'pending',
          updated_at: sql`now()`,
          error_code: null,
          error_message: null,
        })
        .where('run_id', '=', runId)
        .where('status', '=', 'extracting')
        .execute()
    }
    await tx
      .updateTable('ingestion_runs')
      .set({
        status,
        stage: status === 'queued' ? 'queued' : 'cancelled',
        updated_at: sql`now()`,
        ...(status === 'cancelled'
          ? { cancelled_at: sql`now()` }
          : { error_code: null, error_message: null }),
      })
      .where('id', '=', runId)
      .where('status', 'not in', ['completed', 'cancelled'])
      .execute()
  })
}

export function registerJobHandlers(services: ServerServices): void {
  services.jobs.setFailureHandler(async (job, error, code) => {
    if (job.kind === 'interpret.source') {
      const payload = jobPayload<{ attemptId: string }>(job)
      await services.database.db
        .updateTable('interpretation_attempts')
        .set({
          status: 'failed',
          completed_at: sql`now()`,
          error_code: code,
          error_message: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
        })
        .where('id', '=', payload.attemptId)
        .where('status', 'in', ['pending', 'running'])
        .execute()
      return
    }
    if (job.kind === 'foundation.run') {
      const payload = jobPayload<{ runId: string }>(job)
      await services.database.db
        .updateTable('ingestion_runs')
        .set({
          status: 'failed',
          stage: 'failed',
          error_code: code,
          error_message: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
          updated_at: sql`now()`,
        })
        .where('id', '=', payload.runId)
        .where('status', 'not in', ['completed', 'cancelled'])
        .execute()
    }
  })

  services.jobs.register('interpret.source', async ({ job, signal }) => {
    const payload = jobPayload<{ attemptId: string; sourceRevisionId: string }>(job)
    const context = await ownerContext(services)
    const attempt = await services.database.db
      .selectFrom('interpretation_attempts')
      .select(['status', 'proposal_id'])
      .where('id', '=', payload.attemptId)
      .executeTakeFirst()
    if (!attempt) return { skipped: 'attempt-not-found' }
    if (!['pending', 'running'].includes(attempt.status)) return { skipped: attempt.status }

    const existingProposal = await services.database.db
      .selectFrom('proposals')
      .select('id')
      .where('attempt_id', '=', payload.attemptId)
      .executeTakeFirst()
    if (existingProposal) {
      await services.database.db
        .updateTable('interpretation_attempts')
        .set({
          status: 'completed',
          completed_at: sql`now()`,
          proposal_id: existingProposal.id,
          error_code: null,
          error_message: null,
        })
        .where('id', '=', payload.attemptId)
        .execute()
      return { recoveredProposalId: existingProposal.id }
    }

    const result = await interpretSource(context, {
      sourceRevisionId: payload.sourceRevisionId,
      provider: services.provider,
      autoIntegrate: context.autoIntegrate,
      attemptId: payload.attemptId,
      signal,
    })
    if (isInterrupted(signal)) {
      await resetAttemptForRetry(services, payload.attemptId, 'pending')
      throw new JobInterruptedError()
    }
    if (isCancelled(signal)) {
      throw new JobCancelledError('Interpretation was cancelled')
    }
    if (result.integration) {
      await afterWrite(
        services,
        result.integration.affectedObjects.map((object) => object.id),
      )
    }
    if (result.status === 'failed') {
      const code = result.error?.code ?? 'AI_INVALID_OUTPUT'
      if (!['AI_INPUT_TOO_LARGE', 'VALIDATION'].includes(code)) {
        await resetAttemptForRetry(services, payload.attemptId, 'pending')
        const error = new Error(result.error?.message ?? 'Interpretation failed')
        Object.assign(error, { code })
        throw error
      }
    }
    return result
  })

  services.jobs.register('foundation.run', async ({ job, signal }) => {
    const payload = jobPayload<{ runId: string }>(job)
    const context = await ownerContext(services)
    try {
      const result = await runFoundation(context, {
        runId: payload.runId,
        provider: services.provider,
        signal,
        onProgress: async (affectedObjectIds) => {
          await afterWrite(services, affectedObjectIds)
        },
      })
      if (isInterrupted(signal)) {
        await resetFoundationForRetry(services, payload.runId, 'queued')
        throw new JobInterruptedError()
      }
      if (isCancelled(signal) || result.status === 'cancelled') {
        return result
      }
      return result
    } catch (error) {
      if (isInterrupted(signal)) {
        await resetFoundationForRetry(services, payload.runId, 'queued')
        throw new JobInterruptedError()
      }
      if (isCancelled(signal)) {
        await resetFoundationForRetry(services, payload.runId, 'cancelled')
        throw error
      }
      throw error
    }
  })

  services.jobs.register('understand', async ({ job, signal }) => {
    const payload = jobPayload<{ reach?: 'changes' | 'everything' }>(job)
    const context = await ownerContext(services)
    if (payload.reach === 'everything') return reflect(context, services.provider, { signal })
    // A write during a run cannot requeue it, so keep reading until nothing new is left.
    let report = await understandChanges(context, services.provider, { signal })
    for (
      let round = 1;
      round < UNDERSTAND_ROUNDS && (await understandingBehind(context));
      round++
    ) {
      report = await understandChanges(context, services.provider, { signal })
    }
    return report
  })

  services.jobs.register('embeddings.refresh', async () => {
    if (!services.provider?.embeddingModel) return { skipped: 'no-embedding-model' }
    const context = await ownerContext(services)
    await refreshEmbeddings(context, services.provider)
    return { ok: true }
  })
}

export async function retryDurableJob(services: ServerServices, jobId: string): Promise<boolean> {
  const job = await services.database.db
    .selectFrom('jobs')
    .selectAll()
    .where('id', '=', jobId)
    .executeTakeFirst()
  if (!job || (job.status !== 'failed' && job.status !== 'cancelled')) return false
  if (!(await services.jobs.retry(jobId))) return false
  const payload = jobPayload<{ attemptId?: string; runId?: string }>(job)
  if (job.kind === 'interpret.source' && payload.attemptId) {
    await resetAttemptForRetry(services, payload.attemptId, 'pending')
  }
  if (job.kind === 'foundation.run' && payload.runId) {
    await services.database.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('ingestion_segments')
        .set({
          status: 'pending',
          completed_at: null,
          error_code: null,
          error_message: null,
          updated_at: sql`now()`,
        })
        .where('run_id', '=', payload.runId as string)
        .where('status', 'in', ['failed', 'cancelled'])
        .execute()
      await tx
        .updateTable('ingestion_runs')
        .set({
          status: 'queued',
          stage: 'queued',
          completed_at: null,
          cancelled_at: null,
          error_code: null,
          error_message: null,
          updated_at: sql`now()`,
        })
        .where('id', '=', payload.runId as string)
        .where('status', 'not in', ['completed'])
        .execute()
    })
  }
  return true
}

export async function cancelDurableJob(services: ServerServices, jobId: string): Promise<boolean> {
  const job = await services.database.db
    .selectFrom('jobs')
    .selectAll()
    .where('id', '=', jobId)
    .executeTakeFirst()
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return false
  if (!(await services.jobs.cancel({ id: jobId }))) return false
  const payload = jobPayload<{ attemptId?: string; runId?: string }>(job)
  if (job.kind === 'interpret.source' && payload.attemptId) {
    await services.database.db
      .updateTable('interpretation_attempts')
      .set({
        status: 'cancelled',
        completed_at: sql`now()`,
        error_code: 'AI_CANCELLED',
        error_message: 'Cancelled by the owner',
      })
      .where('id', '=', payload.attemptId)
      .where('status', 'in', ['pending', 'running'])
      .execute()
  }
  if (job.kind === 'foundation.run' && payload.runId) {
    await services.database.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('ingestion_segments')
        .set({
          status: 'cancelled',
          completed_at: sql`now()`,
          error_code: 'AI_CANCELLED',
          error_message: 'Cancelled by the owner. Retry to continue from completed sections.',
          updated_at: sql`now()`,
        })
        .where('run_id', '=', payload.runId as string)
        .where('status', 'in', ['pending', 'extracting'])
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
        .where('id', '=', payload.runId as string)
        .where('status', 'not in', ['completed', 'cancelled'])
        .execute()
    })
  }
  return true
}
