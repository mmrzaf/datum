import { loadEnvFile, migrateOnly } from '../bootstrap.js'
import { loadConfig } from '../config.js'

loadEnvFile()

const config = loadConfig()
await migrateOnly(config)
