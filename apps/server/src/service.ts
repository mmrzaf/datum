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
import { type JsonValue, LONG_TEXT_CHARACTERS } from '@datum/contracts'
import { loadCatalog, seedDefaultViews, setSetting } from '@datum/database'
import { createFoundationRun, findFoundationRunBySource, PROMPT_VERSION } from '@datum/intelligence'
import { normalizeLabel } from '@datum/kernel'
import { sql } from 'kysely'
import { hashPassword, newSessionToken } from './auth'

import type { ServerServices } from './service-context'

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
  if (characters >= LONG_TEXT_CHARACTERS) {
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
