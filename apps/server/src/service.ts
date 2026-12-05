import { unlink } from 'node:fs/promises'
import path from 'node:path'
import {
  ChangeRecorder,
  finishChangeset,
  newId,
  recordClassificationClaim,
  type ServiceContext,
  startChangeset,
} from '@datum/application'
import type { JsonValue } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { getSetting, loadCatalog, seedDefaultViews, setSetting } from '@datum/database'
import {
  type AiProvider,
  createFoundationRun,
  findFoundationRunBySource,
  interpretSource,
  PROMPT_VERSION,
  refreshEmbeddings,
  runFoundation,
} from '@datum/intelligence'
import { normalizeLabel } from '@datum/kernel'
import { refreshSearchDocuments } from '@datum/query'
import { sql } from 'kysely'
import { hashPassword, newSessionToken, sessionUser } from './auth.js'
import type { AppConfig } from './config.js'
import { type DurableJobQueue, JobCancelledError, JobInterruptedError } from './jobs.js'

export interface ServerServices {
  config: AppConfig
  database: DatabaseHandle
  provider: AiProvider | null
  jobs: DurableJobQueue
}

export async function loadServiceContext(
  services: ServerServices,
  userId: string,
): Promise<ServiceContext> {
  const user = await sessionUser(services.database.db, userId)
  if (!user) {
    const error = new Error('User not found')
    Object.assign(error, { code: 'UNAUTHENTICATED' })
    throw error
  }
  const owner = await getSetting<string>(services.database, 'owner_entity_id')
  if (!owner) {
    const error = new Error('Datum has not been set up')
    Object.assign(error, { code: 'SETUP_REQUIRED' })
    throw error
  }
  const autoIntegrate = (await getSetting<boolean>(services.database, 'auto_integrate')) ?? true
  const confidenceThreshold =
    (await getSetting<number>(services.database, 'confidence_threshold')) ?? 0.55
  return {
    db: services.database.db,
    ownerEntityId: owner,
    actorId: owner,
    timezone: user.timezone,
    locale: user.locale,
    baseCurrency: user.baseCurrency,
    autoIntegrate,
    confidenceThreshold,
    artifactRoot: services.config.artifactRoot,
  }
}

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

async function ownerContext(services: ServerServices): Promise<ServiceContext> {
  const ownerUserId = await getSetting<string>(services.database, 'owner_user_id')
  if (!ownerUserId) {
    const error = new Error('Datum has not been set up')
    Object.assign(error, { code: 'SETUP_REQUIRED' })
    throw error
  }
  return loadServiceContext(services, ownerUserId)
}

function jobPayload<T>(job: { payload: unknown }): T {
  if (typeof job.payload === 'string') return JSON.parse(job.payload) as T
  return (job.payload ?? {}) as T
}

function isInterrupted(signal: AbortSignal): boolean {
  return (signal.reason as { code?: string } | undefined)?.code === 'JOB_INTERRUPTED'
}

function isCancelled(signal: AbortSignal): boolean {
  return (signal.reason as { code?: string } | undefined)?.code === 'JOB_CANCELLED'
}

async function resetAttemptForRetry(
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

async function resetFoundationForRetry(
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

  services.jobs.register('embeddings.refresh', async () => {
    if (!services.provider?.embeddingModel) return { skipped: 'no-embedding-model' }
    const context = await ownerContext(services)
    await refreshEmbeddings(context, services.provider)
    return { ok: true }
  })
}

export interface SetupInput {
  displayName: string
  password: string
  timezone: string
  locale: string
  baseCurrency: string
}

export async function createOwnerAccount(
  services: ServerServices,
  input: SetupInput,
): Promise<{ userId: string; ownerEntityId: string; sessionToken: string }> {
  const db = services.database.db
  const count = await db
    .selectFrom('users')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .executeTakeFirst()
  if (Number(count?.count ?? '0') > 0) {
    const error = new Error('Datum already has an owner')
    Object.assign(error, { code: 'SETUP_COMPLETE' })
    throw error
  }
  const passwordHash = await hashPassword(input.password)
  const userId = newId()
  const ownerEntityId = newId()
  const session = newSessionToken()
  await db.transaction().execute(async (tx) => {
    const started = await startChangeset(tx, {
      actorId: ownerEntityId,
      kind: 'setup',
      idempotencyKey: 'setup:owner',
      request: { displayName: input.displayName, timezone: input.timezone },
      note: 'Initial owner identity',
      metadata: { system: true },
    })
    await tx.insertInto('objects').values({ id: ownerEntityId, kind: 'entity' }).execute()
    await tx.insertInto('entities').values({ id: ownerEntityId }).execute()
    await tx
      .insertInto('identity_aliases')
      .values({
        entity_id: ownerEntityId,
        label: input.displayName,
        normalized: normalizeLabel(input.displayName),
        kind: 'name',
        is_preferred: true,
        created_changeset_id: started.changesetId,
      })
      .execute()
    await tx
      .insertInto('users')
      .values({
        id: userId,
        username: 'owner',
        display_name: input.displayName,
        password_hash: passwordHash,
        timezone: input.timezone,
        locale: input.locale,
        base_currency: input.baseCurrency.toUpperCase(),
      })
      .execute()
    const settings: Array<[string, unknown]> = [
      ['owner_entity_id', ownerEntityId],
      ['owner_user_id', userId],
      ['auto_integrate', true],
      ['confidence_threshold', 0.55],
      ['initialized_at', new Date().toISOString()],
    ]
    for (const [key, value] of settings) {
      await tx
        .insertInto('app_settings')
        .values({ key, value: JSON.stringify(value) })
        .onConflict((conflict) =>
          conflict
            .column('key')
            .doUpdateSet({ value: JSON.stringify(value), updated_at: sql`now()` }),
        )
        .execute()
    }
    await tx
      .insertInto('sessions')
      .values({
        user_id: userId,
        token_hash: session.hash,
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
      .execute()
    const recorder = new ChangeRecorder()
    const catalog = await loadCatalog(tx)
    const setupContext: ServiceContext = {
      db: tx,
      ownerEntityId,
      actorId: ownerEntityId,
      timezone: input.timezone,
      locale: input.locale,
      baseCurrency: input.baseCurrency,
      autoIntegrate: true,
      confidenceThreshold: 0.55,
      artifactRoot: services.config.artifactRoot,
    }
    await recordClassificationClaim(tx, setupContext, catalog, recorder, {
      changesetId: started.changesetId,
      subjectId: ownerEntityId,
      typeKey: 'core.person',
      qualifiers: { basis: 'stated', status: 'accepted', modality: 'actual' },
    })
    recorder.record({
      kind: 'owner',
      objectId: ownerEntityId,
      label: input.displayName,
      payload: { setup: true },
    })
    recorder.affect({ id: ownerEntityId, kind: 'entity', label: input.displayName })
    await finishChangeset(tx, started, recorder, { ownerEntityId })
  })
  await seedDefaultViews(services.database)
  return { userId, ownerEntityId, sessionToken: session.token }
}

export async function createSession(services: ServerServices, userId: string): Promise<string> {
  const session = newSessionToken()
  await services.database.db
    .insertInto('sessions')
    .values({
      user_id: userId,
      token_hash: session.hash,
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    })
    .execute()
  return session.token
}

const AUTO_FOUNDATION_THRESHOLD = 30_000

export async function queueInterpretation(
  services: ServerServices,
  context: ServiceContext,
  sourceRevisionId: string,
): Promise<{
  attemptId: string | null
  status: 'queued' | 'disabled'
  foundationRunId?: string
  notice?: string
}> {
  if (!services.provider) return { attemptId: null, status: 'disabled' }

  const source = await services.database.db
    .selectFrom('source_revisions')
    .select(['content_text'])
    .where('id', '=', sourceRevisionId)
    .executeTakeFirst()
  const characters = Array.from(source?.content_text ?? '').length
  if (characters >= AUTO_FOUNDATION_THRESHOLD) {
    try {
      let run = await findFoundationRunBySource(context, sourceRevisionId, 1)
      if (!run) {
        await createFoundationRun(context, {
          sourceId: (
            await services.database.db
              .selectFrom('source_revisions')
              .select('source_id')
              .where('id', '=', sourceRevisionId)
              .executeTakeFirstOrThrow()
          ).source_id,
          sourceRevisionId,
          provider: services.provider,
        })
        run = await findFoundationRunBySource(context, sourceRevisionId, 1)
      }
      if (!run) throw new Error('The long-form reading could not be created')
      if (run.status === 'completed' || run.status === 'cancelled') {
        return {
          attemptId: null,
          status: 'disabled',
          foundationRunId: run.id,
          notice:
            run.status === 'completed'
              ? 'This source already has a completed long-form reading.'
              : 'The existing long-form reading was cancelled. Resume it from Foundation.',
        }
      }
      await queueFoundationRun(services, context, run.id)
      return {
        attemptId: null,
        status: 'queued',
        foundationRunId: run.id,
        notice:
          'This is a long capture, so Datum is reading it as one connected narrative with section checkpoints.',
      }
    } catch (error) {
      const code = (error as { code?: string }).code
      return {
        attemptId: null,
        status: 'disabled',
        notice:
          code === 'FOUNDATION_INPUT_TOO_LARGE'
            ? 'The source is preserved, but it exceeds the long-form section limit. Split it into related narratives.'
            : `The source is preserved, but long-form reading could not start: ${
                error instanceof Error ? error.message : String(error)
              }`,
      }
    }
  }

  const attemptId = await services.database.db.transaction().execute(async (tx) => {
    const attempt = await tx
      .insertInto('interpretation_attempts')
      .values({
        source_revision_id: sourceRevisionId,
        status: 'pending',
        provider: services.provider?.name ?? null,
        model: services.provider?.model ?? null,
        prompt_version: PROMPT_VERSION,
        created_by: context.ownerEntityId,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await services.jobs.enqueue(
      {
        kind: 'interpret.source',
        dedupeKey: `interpret:${attempt.id}`,
        payload: { attemptId: attempt.id, sourceRevisionId },
        maxAttempts: 3,
      },
      tx,
    )
    return attempt.id
  })
  return { attemptId, status: 'queued' }
}

export async function queueFoundationRun(
  services: ServerServices,
  _context: ServiceContext,
  runId: string,
): Promise<{ queued: boolean; status: 'queued' | 'waiting_model' }> {
  if (!services.provider) {
    await services.database.db
      .updateTable('ingestion_runs')
      .set({
        status: 'waiting_model',
        stage: 'failed',
        error_code: 'AI_UNAVAILABLE',
        error_message:
          'The narrative is stored. Configure a local model, then resume this reading.',
        updated_at: sql`now()`,
      })
      .where('id', '=', runId)
      .where('status', 'not in', ['completed', 'cancelled'])
      .execute()
    return { queued: false, status: 'waiting_model' }
  }
  await services.jobs.enqueue({
    kind: 'foundation.run',
    dedupeKey: `foundation:${runId}`,
    payload: { runId },
    maxAttempts: 5,
  })
  await services.database.db
    .updateTable('ingestion_runs')
    .set({
      status: 'queued',
      stage: 'queued',
      error_code: null,
      error_message: null,
      updated_at: sql`now()`,
    })
    .where('id', '=', runId)
    .where('status', 'in', ['queued', 'failed', 'waiting_model'])
    .execute()
  return { queued: true, status: 'queued' }
}

export async function afterWrite(
  services: ServerServices,
  objectIds: readonly string[],
): Promise<void> {
  const expanded = new Set(objectIds)
  const assertionIds = objectIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id))
  if (assertionIds.length) {
    try {
      const rows = await sql<{ object_id: string | null }>`
        SELECT p.subject_id AS object_id
          FROM assertions a
          JOIN propositions p ON p.id = a.current_proposition_id
         WHERE a.id IN (${sql.join(
           assertionIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
        UNION
        SELECT p.relation_id AS object_id
          FROM assertions a
          JOIN propositions p ON p.id = a.current_proposition_id
         WHERE a.id IN (${sql.join(
           assertionIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
      `.execute(services.database.db)
      for (const row of rows.rows) if (row.object_id) expanded.add(row.object_id)
    } catch {
      // Indexing is derived; a failed expansion must not fail an already committed write.
    }
  }
  try {
    await refreshSearchDocuments(services.database.db, [...expanded])
  } catch (error) {
    await services.database.db
      .updateTable('index_state')
      .set({
        dirty: true,
        last_error: error instanceof Error ? error.message.slice(0, 1_000) : String(error),
      })
      .where('id', '=', 1)
      .execute()
  }
  if (services.provider?.embeddingModel) {
    await services.jobs
      .enqueue({
        kind: 'embeddings.refresh',
        dedupeKey: 'embeddings',
        payload: {},
        maxAttempts: 3,
      })
      .catch(() => undefined)
  }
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

export async function updateSetting(
  services: ServerServices,
  key: string,
  value: JsonValue,
): Promise<void> {
  await setSetting(services.database, key, value)
}

/** Remove abandoned staged uploads and their content-addressed bytes. */
export async function cleanupStagedArtifacts(services: ServerServices): Promise<number> {
  const rows = await services.database.db
    .selectFrom('artifacts')
    .select(['id', 'storage_key'])
    .where('status', '=', 'staged')
    .where(sql<boolean>`created_at < now() - interval '24 hours'`)
    .execute()
  const root = path.resolve(services.config.artifactRoot)
  for (const row of rows) {
    await services.database.db.deleteFrom('artifacts').where('id', '=', row.id).execute()
    const remaining = await services.database.db
      .selectFrom('artifacts')
      .select('id')
      .where('storage_key', '=', row.storage_key)
      .executeTakeFirst()
    if (remaining) continue
    const filePath = path.resolve(root, row.storage_key)
    if (!filePath.startsWith(`${root}${path.sep}`)) continue
    await unlink(filePath).catch(() => undefined)
  }
  return rows.length
}
