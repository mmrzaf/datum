import { type Kysely, sql } from 'kysely'
import { type Migration, type MigrationProvider, Migrator } from 'kysely/migration'
import type { Database } from '../schema'
import { MIGRATION_001_STATEMENTS } from './001-initial'
import { MIGRATION_002_STATEMENTS } from './002-identity-distinctions'
import { MIGRATION_003_STATEMENTS } from './003-derivations'

async function runStatements(db: Kysely<unknown>, statements: readonly string[]): Promise<void> {
  for (const statement of statements) {
    await sql.raw(statement).execute(db)
  }
}

const migrations: Record<string, Migration> = {
  '001_initial': {
    up: async (db) => runStatements(db, MIGRATION_001_STATEMENTS),
  },
  '002_identity_distinctions': {
    up: async (db) => runStatements(db, MIGRATION_002_STATEMENTS),
  },
  '003_derivations': {
    up: async (db) => runStatements(db, MIGRATION_003_STATEMENTS),
  },
}

const provider: MigrationProvider = {
  getMigrations: async () => migrations,
}

export interface MigrationReport {
  ok: boolean
  executed: string[]
  error?: Error
}

export async function migrateToLatest(db: Kysely<Database>): Promise<MigrationReport> {
  const migrator = new Migrator({ db, provider })
  const { error, results } = await migrator.migrateToLatest()
  const executed = (results ?? [])
    .filter((result) => result.status === 'Success')
    .map((result) => result.migrationName)
  if (error)
    return { ok: false, executed, error: error instanceof Error ? error : new Error(String(error)) }
  return { ok: true, executed }
}

export async function migrationStatus(
  db: Kysely<Database>,
): Promise<Array<{ name: string; executed: boolean }>> {
  const migrator = new Migrator({ db, provider })
  const list = await migrator.getMigrations()
  return list.map((migration) => ({
    name: migration.name,
    executed: migration.executedAt !== undefined,
  }))
}

export async function resetSchemaForTests(db: Kysely<Database>): Promise<void> {
  await sql`DROP SCHEMA public CASCADE`.execute(db)
  await sql`CREATE SCHEMA public`.execute(db)
  await sql`GRANT ALL ON SCHEMA public TO public`.execute(db)
}
