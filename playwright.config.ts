import { defineConfig, devices } from '@playwright/test'

const webPort = Number(process.env.E2E_WEB_PORT ?? 5173)
const apiPort = Number(process.env.E2E_API_PORT ?? 3001)

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /phone\.spec\.ts/,
    },
    {
      // A touch screen at phone size; runs after the desktop workflow has set up the owner.
      name: 'phone',
      use: { ...devices['Pixel 7'] },
      testMatch: /phone\.spec\.ts/,
      dependencies: ['chromium'],
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx scripts/e2e-api.ts',
      url: `http://127.0.0.1:${apiPort}/healthz`,
      env: { E2E_API_PORT: String(apiPort), E2E_WEB_PORT: String(webPort) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // The built application, as it ships.
      command: `pnpm exec vite build --config apps/web/vite.config.ts && pnpm exec vite preview --config apps/web/vite.config.ts --port ${webPort} --strictPort`,
      url: `http://localhost:${webPort}`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_TARGET: `http://127.0.0.1:${apiPort}` },
    },
  ],
})
