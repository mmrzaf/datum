/**
 * Integrity audit for knowledge written by earlier versions.
 *
 *   node dist/integrity.js                  read-only report
 *   node dist/integrity.js --json           the same report as JSON
 *   node dist/integrity.js --repair <ids>   apply only the named repairable items (comma-separated)
 *
 * Nothing changes without --repair, and a repair applies exactly the items named.
 */
import { migrationStatus } from '@datum/database'
import { auditIntegrity, type IntegrityKind, repairIntegrity } from '@datum/intelligence'
import { loadEnvFile } from '../bootstrap'
import { loadConfig } from '../config'
import { afterWrite, createServerServices } from '../service-context'
import { ownerContext } from '../service-jobs'

const HEADINGS: Record<IntegrityKind, string> = {
  stints: 'Separate periods merged into one connection (repairable)',
  voices: "One person's claim folded into someone else's same connection (information)",
  alias: 'Names attached by an unconfirmed identity link (repairable)',
  link: 'Identities linked from notes that never name them (check by hand)',
  merge: 'Merges whose earlier history now reads as the survivor (information)',
  names: 'Possibly the same person (information)',
  attributed: 'Claims someone else made, now shown as theirs until you agree (information)',
  joined: 'Promises, debts or payments that may hold several as one (check by hand)',
}

loadEnvFile()
const args = process.argv.slice(2)
const repairIndex = args.indexOf('--repair')
const repairIds =
  repairIndex >= 0
    ? (args[repairIndex + 1] ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    : null

const services = createServerServices(loadConfig(), 'datum-integrity')
try {
  // The audit reads the current schema; on an older one it would fail half-way with a SQL error.
  const pending = (await migrationStatus(services.database.db)).filter((m) => !m.executed)
  if (pending.length) {
    throw new Error(
      `The database is not upgraded yet (${pending.map((m) => m.name).join(', ')} pending). ` +
        'Start this version once, or run its migrate command, then audit again.',
    )
  }
  const context = await ownerContext(services)
  if (repairIds) {
    if (!repairIds.length) throw new Error('--repair needs a comma-separated list of item ids')
    const result = await repairIntegrity(context, repairIds)
    await afterWrite(services, result.affectedObjectIds)
    for (const id of result.applied) console.log(`repaired  ${id}`)
    for (const item of result.skipped) console.log(`skipped   ${item.id}: ${item.reason}`)
  } else {
    const report = await auditIntegrity(context)
    if (args.includes('--json')) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      for (const kind of Object.keys(HEADINGS) as IntegrityKind[]) {
        const items = report.items.filter((item) => item.kind === kind)
        console.log(`\n${HEADINGS[kind]}: ${items.length}`)
        for (const item of items) {
          console.log(`  ${item.summary}`)
          console.log(`    id: ${item.id}`)
          if (item.kind === 'stints') {
            console.log(`    periods: ${(item.details.periods as string[]).join(' | ')}`)
            if (item.details.conflict) console.log(`    ${item.details.conflict}`)
          }
          if (item.kind === 'alias') {
            console.log(`    earlier names: ${(item.details.earlierNames as string[]).join(', ')}`)
          }
        }
      }
      console.log('\nNothing was changed. Repair chosen items with --repair <id>,<id>.')
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  await services.database.close()
}
