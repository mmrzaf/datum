import { createDatabase, seedCoreOntology } from '@datum/database'
import { loadEnvFile } from '../bootstrap.js'
import { loadConfig } from '../config.js'

loadEnvFile()

const config = loadConfig()
const handle = createDatabase({
  connectionString: config.databaseUrl,
  applicationName: 'datum-seed',
})
try {
  const report = await seedCoreOntology(handle)
  console.log(
    `Core ontology seeded: ${report.inserted} inserted, ${report.skipped} already present.`,
  )
} finally {
  await handle.close()
}
