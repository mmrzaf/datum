import { createDatabase, seedCoreOntology } from '@datum/database'
import { loadEnvFile } from '../bootstrap'
import { loadConfig } from '../config'

loadEnvFile()

const config = loadConfig()
const handle = createDatabase({
  connectionString: config.databaseUrl,
  applicationName: 'datum-seed',
})
try {
  const report = await seedCoreOntology(handle)
  console.log(
    `Core ontology seeded: ${report.inserted} added, ${report.revised} revised, ` +
      `${report.kept} kept as you changed them, ${report.skipped} unchanged.`,
  )
} finally {
  await handle.close()
}
