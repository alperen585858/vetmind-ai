import { defineConfig, devices } from '@playwright/test'
import { choosePorts } from './scripts/e2e-ports.mjs'

const protectedE2e = process.env.E2E_PROTECTED === '1'
// Protected runs get their own folders so a later run never wipes an earlier failure's traces.
const outputDir = protectedE2e ? 'test-results-protected' : 'test-results'

// Chosen once: the processes that run the tests read this file again and take over the choice.
if (!process.env.E2E_NO_WEBSERVER && !process.env.E2E_PORTS) process.env.E2E_PORTS = JSON.stringify(await choosePorts())
const ports = JSON.parse(process.env.E2E_PORTS || '{"api":8000,"web":5173,"moved":false}') as { api: number; web: number; moved: boolean }
const api = `http://127.0.0.1:${ports.api}`
const web = `http://127.0.0.1:${ports.web}`
// The specs and their helpers call the backend directly. An address left over in the shell could be the
// development server, so with moved ports only the servers started here count.
if (ports.moved) Object.assign(process.env, { E2E_API_URL: `${api}/api/v1`, E2E_BASE_URL: web })
const site = `${outputDir}/site`

/**
 * Browser E2E — system Google Chrome (channel: chrome).
 * Backend uses an isolated sqlite + quarantine under e2e/.data (not production data).
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // One retry on CI absorbs rare network/startup hiccups; a broken test still fails.
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  outputDir,
  reporter: [['list'], ['html', { open: 'never', outputFolder: protectedE2e ? 'e2e-report-protected' : 'e2e-report' }]],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL || web,
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'desktop-chrome',
      testIgnore: [/protected\.spec\.ts/],
      use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile-chrome',
      testMatch: /demo-journey\.spec\.ts/,
      use: { ...devices['Pixel 5'], channel: 'chrome' },
    },
    ...(protectedE2e
      ? [
          {
            name: 'e2e-protected',
            testMatch: /protected\.spec\.ts/,
            use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1280, height: 800 } },
          },
        ]
      : []),
  ],
  webServer: process.env.E2E_NO_WEBSERVER
    ? undefined
    : [
        {
          // Cross-platform (Windows/macOS/Linux/CI): wipes e2e/.data and starts uvicorn from
          // backend/.venv; E2E_PROTECTED=1 switches to auth-on protected mode.
          command: 'node scripts/e2e-backend.mjs',
          url: `${api}/api/v1/health`,
          env: { E2E_BACKEND_PORT: String(ports.api) },
          // Prefer a process we control so storage wipe always applies.
          reuseExistingServer: false,
          timeout: 90_000,
        },
        {
          // Beside a running development server a build is served: Vite allows one development server per checkout.
          command: ports.moved
            ? `npx vite build --outDir ${site} --emptyOutDir --logLevel error && npx vite preview --outDir ${site} --host 127.0.0.1 --port ${ports.web} --strictPort`
            : `npx vite --host 127.0.0.1 --port ${ports.web} --strictPort`,
          url: web,
          // Sample DICOM sets are test fixtures; only e2e builds show them (issue #95).
          env: { VITE_ENABLE_DEMO_FIXTURES: '1', VETMIND_API_PROXY: api },
          reuseExistingServer: false,
          timeout: 90_000,
        },
      ],
})
