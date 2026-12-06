import { randomUUID } from 'node:crypto'
import type { ServiceContext } from '@datum/application'
import {
  createDatabase,
  type DatabaseHandle,
  migrateToLatest,
  resetSchemaForTests,
  seedCoreOntology,
  setSetting,
} from '@datum/database'
import pg from 'pg'
import { afterAll, beforeAll } from 'vitest'

export const TEST_DATABASE_URL =
  process.env.DATABASE_URL_TEST ?? 'postgres://datum:datum_dev_password@127.0.0.1:55432/datum_test'
export const TEST_ADMIN_URL =
  process.env.DATABASE_ADMIN_URL ?? 'postgres://datum:datum_dev_password@127.0.0.1:55432/postgres'

let databaseReady = false

async function ensureTestDatabase(): Promise<void> {
  if (databaseReady) return
  const databaseName = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, '')
  const client = new pg.Client({ connectionString: TEST_ADMIN_URL })
  await client.connect()
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      databaseName,
    ])
    if (exists.rowCount === 0) {
      await client.query(`CREATE DATABASE "${databaseName.replaceAll('"', '""')}"`)
    }
  } finally {
    await client.end()
  }
  databaseReady = true
}

export interface TestWorld {
  handle: DatabaseHandle
  context: ServiceContext
  ownerId: string
}

export async function resetWorld(options?: { autoIntegrate?: boolean }): Promise<TestWorld> {
  await ensureTestDatabase()
  const handle = createDatabase({ connectionString: TEST_DATABASE_URL, maxConnections: 4 })
  return resetWorldInPlace(handle, options)
}

export async function resetWorldInPlace(
  handle: DatabaseHandle,
  options?: { autoIntegrate?: boolean },
): Promise<TestWorld> {
  await resetSchemaForTests(handle.db)
  const migration = await migrateToLatest(handle.db)
  if (!migration.ok) {
    throw migration.error ?? new Error('Test migration failed')
  }
  await seedCoreOntology(handle)
  const ownerId = randomUUID()
  await handle.db.insertInto('objects').values({ id: ownerId, kind: 'entity' }).execute()
  await handle.db.insertInto('entities').values({ id: ownerId }).execute()
  await handle.db
    .insertInto('identity_aliases')
    .values({
      entity_id: ownerId,
      label: 'Owner',
      normalized: 'owner',
      kind: 'name',
      is_preferred: true,
    })
    .execute()
  await setSetting(handle, 'owner_entity_id', ownerId)
  await setSetting(handle, 'auto_integrate', options?.autoIntegrate ?? true)
  await setSetting(handle, 'confidence_threshold', 0.55)
  return {
    handle,
    ownerId,
    context: {
      db: handle.db,
      ownerEntityId: ownerId,
      actorId: ownerId,
      timezone: 'Europe/Berlin',
      locale: 'en',
      baseCurrency: 'EUR',
      autoIntegrate: options?.autoIntegrate ?? true,
      confidenceThreshold: 0.55,
    },
  }
}

export function registerWorldLifecycle(
  getWorld: () => TestWorld | null,
  setWorld: (world: TestWorld | null) => void,
): void {
  beforeAll(async () => {
    setWorld(await resetWorld())
  })
  afterAll(async () => {
    const world = getWorld()
    if (world) await world.handle.close()
  })
}
