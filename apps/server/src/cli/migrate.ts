import { loadEnvFile, migrateOnly } from '../bootstrap'
import { loadConfig } from '../config'

loadEnvFile()

const config = loadConfig()
await migrateOnly(config)
