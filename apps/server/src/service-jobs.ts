import {
  closeInterruptedReplies,
  conversationBefore,
  conversationMessage,
  replyTo,
  type ServiceContext,
  settleKeeping,
  undecidedMessages,
} from '@datum/application'
import { getSetting } from '@datum/database'
import {
  approveProposal,
  interpretSource,
  isClear,
  isModelOut,
  portraitProgress,
  reflect,
  refreshEmbeddings,
  refreshPortrait,
  reviseProposal,
  runFoundation,
  understandChanges,
  understandingBehind,
  worthKeeping,
} from '@datum/intelligence'
import { sql } from 'kysely'
import { decideKeeping, keepMessage } from './conversation'
import { JobCancelledError, JobInterruptedError } from './jobs'
import { queueInterpretation } from './service'
import { afterWrite, loadServiceContext, type ServerServices } from './service-context'

/** Passes one understanding run makes before leaving later writes to the next run. */
const UNDERSTAND_ROUNDS = 5
/** Notes that make the portrait worth rewriting; fewer wait until a day has gone by. */
const PORTRAIT_NOTES = 5
const PORTRAIT_REST_MS = 24 * 60 * 60 * 1000
const PORTRAIT_ROUNDS = 40

export async function recoverInterruptedWork(services: ServerServices): Promise<void> {
  const db = services.database.db
  await services.jobs.recoverStale()

  await closeInterruptedReplies(db)
  const undecided = await undecidedMessages(db)
  if (undecided.length) {
    const context = await ownerContext(services)
    for (const message of undecided) await decideKeeping(services, context, message)
  }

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

/** Whether enough has been written, or enough time has gone by, to read the new notes. */
async function portraitDue(context: ServiceContext): Promise<boolean> {
  const { unread, updatedAt } = await portraitProgress(context.db)
  return (
    unread >= PORTRAIT_NOTES ||
    (unread > 0 && (!updatedAt || Date.now() - updatedAt.getTime() > PORTRAIT_REST_MS))
  )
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
  /** Why it is not read yet, when it waits for the model. */
  waitingFor: string | null = null,
): Promise<void> {
  await services.database.db
    .updateTable('interpretation_attempts')
    .set({
      status: 'pending',
      completed_at: null,
      error_code: waitingFor,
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

/**
 * A note may answer what an earlier one left open. What waited for the answer is then put right
 * with it, or read once more when nothing could be made of it before.
 */
async function goOnWithAnswered(
  services: ServerServices,
  context: ServiceContext,
  sourceRevisionId: string,
): Promise<void> {
  const answered = await sql<{
    id: string
    question: string
    answer: string
    source_revision_id: string
    proposal_id: string | null
    proposal_status: string | null
  }>`
    SELECT c.id, c.question, c.answer, c.source_revision_id,
           p.id AS proposal_id, p.status AS proposal_status
      FROM clarifications c
      JOIN source_revisions mine ON mine.source_id = c.answer_source_id
      LEFT JOIN proposals p ON p.id = c.proposal_id
     WHERE mine.id = ${sourceRevisionId} AND c.status = 'answered'
  `.execute(context.db)
  for (const row of answered.rows) {
    if (row.proposal_status === 'pending' && row.proposal_id) {
      await services.jobs.enqueue({
        kind: 'finding.revise',
        dedupeKey: `revise:${row.proposal_id}`,
        payload: {
          proposalId: row.proposal_id,
          instruction: `Question: ${row.question}\nAnswer: ${row.answer}`,
        },
      })
    } else if (!row.proposal_id) {
      await queueInterpretation(services, context, row.source_revision_id)
    }
  }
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
      return
    }
    if (job.kind === 'conversation.keep' || job.kind === 'finding.revise') {
      // Neither may cost the owner their words: when a model could not use them, they are a note.
      const context = await ownerContext(services)
      const { messageId } = jobPayload<{ messageId?: string }>(job)
      const message = messageId ? await conversationMessage(context, messageId) : null
      if (message) await keepMessage(services, context, message)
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
      await resetAttemptForRetry(services, payload.attemptId)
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
        await resetAttemptForRetry(services, payload.attemptId, isModelOut(code) ? code : null)
        const error = new Error(result.error?.message ?? 'Interpretation failed')
        Object.assign(error, { code, retryAt: result.error?.retryAt })
        throw error
      }
    }
    await goOnWithAnswered(services, context, payload.sourceRevisionId)
    if (services.provider && (await portraitDue(context))) {
      await services.jobs.enqueue({ kind: 'portrait', dedupeKey: 'portrait' })
    }
    return result
  })

  services.jobs.register('conversation.keep', async ({ job, signal }) => {
    const context = await ownerContext(services)
    const message = await conversationMessage(
      context,
      jobPayload<{ messageId: string }>(job).messageId,
    )
    if (message?.keeping !== 'deciding') return { skipped: message?.keeping ?? 'removed' }
    const [before, reply] = await Promise.all([
      conversationBefore(context, { before: message.id, limit: 1 }),
      replyTo(context, message.id),
    ])
    const said = before[0]?.role === 'datum' ? before[0].content : null
    const keep =
      !services.provider ||
      (await worthKeeping(services.provider, {
        message: message.content,
        before: said,
        ...(reply?.details.served ? { served: reply.details.served } : {}),
        signal,
      }).catch((error: unknown) => {
        // With nobody to ask, everything said is kept, and found again, right away.
        if (isModelOut((error as { code?: string }).code)) return true
        throw error
      }))
    if (isInterrupted(signal)) throw new JobInterruptedError()
    // The owner may have said what to do with it while the model was asked.
    const current = await conversationMessage(context, message.id)
    if (current?.keeping !== 'deciding') return { skipped: current?.keeping ?? 'removed' }
    if (keep) await keepMessage(services, context, current)
    else await settleKeeping(context, current.id, null)
    return { keep }
  })

  services.jobs.register('finding.revise', async ({ job, signal }) => {
    const payload = jobPayload<{ proposalId: string; instruction: string }>(job)
    if (!services.provider) throw new Error('No model is set up')
    const context = await ownerContext(services)
    await reviseProposal(context, services.provider, payload.proposalId, payload.instruction)
    if (isInterrupted(signal)) throw new JobInterruptedError()
    // The owner has just said what was missing. If that settles it, asking again would be a chore.
    if (!context.autoIntegrate || !(await isClear(context, payload.proposalId))) {
      return { added: false }
    }
    const approved = await approveProposal(context, payload.proposalId)
    await afterWrite(
      services,
      approved.affectedObjects.map((object) => object.id),
    )
    return { added: true }
  })

  services.jobs.register('portrait', async ({ signal, heartbeat }) => {
    if (!services.provider) return { skipped: 'no-model' }
    const context = await ownerContext(services)
    let report = await refreshPortrait(context, services.provider, { signal })
    for (
      let round = 1;
      round < PORTRAIT_ROUNDS && (await portraitProgress(context.db)).unread > 0;
      round++
    ) {
      await heartbeat()
      if (isInterrupted(signal)) throw new JobInterruptedError()
      report = await refreshPortrait(context, services.provider, { signal })
    }
    return report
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
      if (!isCancelled(signal) && services.provider && isModelOut(result.error?.code)) {
        throw Object.assign(new Error(result.error?.message), result.error)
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
    await resetAttemptForRetry(services, payload.attemptId)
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
