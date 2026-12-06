/**
 * One-time transition for a database created before the initial-schema squash.
 *
 * The consolidated release has a single `001_initial` migration whose schema is
 * identical to the final schema of the development migration chain. This script
 * verifies that the expected structure is present, then removes the obsolete
 * migration-history rows so Kysely does not report them as missing. It never
 * drops, rewrites or truncates canonical data.
 *
 * Usage:
 *   pnpm exec tsx scripts/baseline-initial-schema.ts          # inspect only
 *   pnpm exec tsx scripts/baseline-initial-schema.ts --apply  # record baseline
 */
import { createDatabase } from '@datum/database'
import { sql } from 'kysely'
import { loadEnvFile } from '../apps/server/src/bootstrap'
import { loadConfig } from '../apps/server/src/config'

loadEnvFile()

const requiredTables = [
  'objects',
  'entities',
  'changesets',
  'change_items',
  'definitions',
  'definition_revisions',
  'identity_aliases',
  'identity_mappings',
  'sources',
  'source_revisions',
  'artifacts',
  'values',
  'relations',
  'relation_revisions',
  'relation_participants',
  'propositions',
  'assertions',
  'assertion_revisions',
  'assertion_contexts',
  'evidence',
  'interpretation_attempts',
  'proposals',
  'capture_threads',
  'clarifications',
  'ingestion_runs',
  'ingestion_segments',
  'ingestion_run_entities',
  'jobs',
  'saved_queries',
  'search_documents',
  'embeddings',
  'users',
  'sessions',
  'api_tokens',
  'app_settings',
  'index_state',
  'deletion_events',
]

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const config = loadConfig()
  const handle = createDatabase({ connectionString: config.databaseUrl, maxConnections: 2 })
  try {
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `.execute(handle.db)
    const present = new Set(tables.rows.map((row) => row.table_name))
    const missing = requiredTables.filter((table) => !present.has(table))
    if (missing.length) {
      throw new Error(
        `The database is missing required tables (${missing.join(', ')}). Restore a current backup or start from a fresh database; this baseline does not create schema.`,
      )
    }
    const history = await sql<{ name: string }>`
      SELECT name FROM kysely_migration ORDER BY name
    `
      .execute(handle.db)
      .catch(() => {
        throw new Error('No migration history exists yet; run pnpm migrate first')
      })
    const names = history.rows.map((row) => row.name)
    const canonical = new Set(['001_initial', '002_source_last_opened'])
    const obsolete = names.filter((name) => !canonical.has(name))
    console.log(`Applied migration history: ${names.join(', ') || '(none)'}`)
    console.log(`Obsolete rows: ${obsolete.join(', ') || '(none)'}`)
    if (!names.includes('001_initial')) {
      throw new Error('The canonical 001_initial migration is not recorded; run pnpm migrate first')
    }
    if (!obsolete.length) {
      console.log('Nothing to baseline.')
      return
    }
    if (!apply) {
      console.log('Dry run. Re-run with --apply to remove only the obsolete history rows.')
      return
    }
    await sql`
      DELETE FROM kysely_migration
       WHERE name NOT IN ('001_initial', '002_source_last_opened')
    `.execute(handle.db)
    console.log(`Baseline recorded. Removed ${obsolete.length} obsolete history row(s).`)
  } finally {
    await handle.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
