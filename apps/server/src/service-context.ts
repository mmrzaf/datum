import type { ServiceContext } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { getSetting } from '@datum/database'
import type { AiProvider } from '@datum/intelligence'
import { refreshSearchDocuments } from '@datum/query'
import { sql } from 'kysely'
import { sessionUser } from './auth'
import type { AppConfig } from './config'
import type { DurableJobQueue } from './jobs'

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
