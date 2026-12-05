import { existsSync } from 'node:fs'
import {
  createDatabase,
  migrateToLatest,
  migrationStatus,
  seedCoreOntology,
  seedDefaultViews,
} from '@datum/database'
import type { AppConfig } from './config.js'

export function loadEnvFile(): void {
  for (const file of ['.env', '../.env', '../../.env']) {
    if (existsSync(file)) {
      process.loadEnvFile(file)
      return
    }
  }
}

export async function ensureSchema(config: AppConfig): Promise<void> {
  const handle = createDatabase({
    connectionString: config.databaseUrl,
    applicationName: 'datum-bootstrap',
  })
  try {
    const status = await migrationStatus(handle.db).catch(() => null)
    const pending = status?.some((migration) => !migration.executed) ?? true
    if (pending) {
      if (!config.autoMigrate) {
        throw new Error(
          'The database schema is not up to date. Run the migration command before starting Datum, or set AUTO_MIGRATE=true.',
        )
      }
      const report = await migrateToLatest(handle.db)
      if (!report.ok) throw report.error ?? new Error('Migration failed')
    }
    await seedCoreOntology(handle)
    await seedDefaultViews(handle)
  } finally {
    await handle.close()
  }
}

export async function migrateOnly(config: AppConfig): Promise<void> {
  const handle = createDatabase({
    connectionString: config.databaseUrl,
    applicationName: 'datum-migrate',
  })
  try {
    const report = await migrateToLatest(handle.db)
    if (!report.ok) throw report.error ?? new Error('Migration failed')
    await seedCoreOntology(handle)
    await seedDefaultViews(handle)
    console.log(`Migrations complete. Executed: ${report.executed.join(', ') || 'none'}`)
  } finally {
    await handle.close()
  }
}
