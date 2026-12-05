import { buildApp } from './app.js'
import { ensureSchema, loadEnvFile } from './bootstrap.js'
import { loadConfig } from './config.js'
import { cleanupStagedArtifacts } from './service.js'

loadEnvFile()

async function main(): Promise<void> {
  const config = loadConfig()
  await ensureSchema(config)
  const { app, services } = await buildApp(config)
  const cleanupTimer = setInterval(
    () =>
      void cleanupStagedArtifacts(services).catch((error) =>
        app.log.warn({ error }, 'Staged artifact cleanup failed'),
      ),
    6 * 60 * 60 * 1000,
  )
  cleanupTimer.unref()
  app.addHook('onClose', async () => clearInterval(cleanupTimer))
  await app.listen({ host: config.host, port: config.port })
  void cleanupStagedArtifacts(services).catch((error) =>
    app.log.warn({ error }, 'Staged artifact cleanup failed'),
  )
  app.log.info(
    { origin: config.appOrigin, version: config.version, ai: config.ai.provider },
    'Datum is ready',
  )

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down')
    await app.close()
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
