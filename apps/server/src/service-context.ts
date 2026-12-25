import type { ServiceContext } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { createDatabase, getSetting } from '@datum/database'
import { type AiProvider, createProvider } from '@datum/intelligence'
import { refreshSearchDocuments } from '@datum/query'
import { sql } from 'kysely'
import { sessionUser } from './auth'
import type { AppConfig } from './config'
import { DurableJobQueue } from './jobs'

export interface ServerServices {
  config: AppConfig
  database: DatabaseHandle
  provider: AiProvider | null
  jobs: DurableJobQueue
}

/**
 * The database, model provider and job queue every entry point shares. The queue is not started
 * here: the server starts its workers, while an admin command only enqueues follow-up work for
 * the running server to pick up.
 */
export function createServerServices(config: AppConfig, applicationName: string): ServerServices {
  const database = createDatabase({
    connectionString: config.databaseUrl,
    applicationName,
    statementTimeoutMs: 30_000,
  })
  const provider = createProvider({
    provider: config.ai.provider,
    baseUrl: config.ai.baseUrl,
    ...(config.ai.apiKey ? { apiKey: config.ai.apiKey } : {}),
    ...(Object.keys(config.ai.headers).length > 0 ? { headers: config.ai.headers } : {}),
    model: config.ai.model,
    ...(config.ai.embeddingModel ? { embeddingModel: config.ai.embeddingModel } : {}),
    timeoutMs: config.ai.timeoutMs,
    temperature: config.ai.extractionTemperature,
  })
  const jobs = new DurableJobQueue(database.db, {
    lanes: {
      'interpret.source': { concurrency: 1, maxAttempts: 3 },
      'foundation.run': { concurrency: 1, maxAttempts: 5 },
      'embeddings.refresh': { concurrency: 1, maxAttempts: 3 },
      // One lane, so a Reflect and a run after a change never write the same conclusion at once.
      understand: { concurrency: 1, maxAttempts: 3 },
      'conversation.keep': { concurrency: 2, maxAttempts: 3 },
      'finding.revise': { concurrency: 1, maxAttempts: 3 },
      portrait: { concurrency: 1, maxAttempts: 3 },
    },
    leaseMs: 45_000,
    stopGraceMs: 10_000,
  })
  return { config, database, provider, jobs }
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
  // What changed may make something follow, or stop following; rules need no model.
  await services.jobs
    .enqueue({ kind: 'understand', dedupeKey: 'understand:changes', payload: { reach: 'changes' } })
    .catch(() => undefined)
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
