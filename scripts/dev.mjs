import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

mkdirSync('tmp', { recursive: true })
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://datum:datum_dev_password@127.0.0.1:55432/datum'
}
if (!process.env.APP_ORIGIN) process.env.APP_ORIGIN = 'http://127.0.0.1:5173'

const env = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== undefined),
)

const server = spawn(
  'pnpm',
  ['exec', 'tsx', 'watch', '--clear-screen=false', 'apps/server/src/main.ts'],
  {
    stdio: 'inherit',
    env,
  },
)
const web = spawn('pnpm', ['exec', 'vite', '--config', 'apps/web/vite.config.ts'], {
  stdio: 'inherit',
  env,
})

const stop = () => {
  server.kill('SIGTERM')
  web.kill('SIGTERM')
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', (code) => {
  if (code && code !== 0) {
    web.kill('SIGTERM')
    process.exit(code)
  }
})
web.on('exit', (code) => {
  if (code && code !== 0) {
    server.kill('SIGTERM')
    process.exit(code)
  }
})

writeFileSync('tmp/dev.pid', `${process.pid}\n`)
