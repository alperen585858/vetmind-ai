import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
import base from '../../playwright.config'

/**
 * Screenshots for design work, not a test suite: CI and `npm run e2e` do not pick up *.shots.ts.
 * Same isolated backend and synthetic demo cases as the browser tests, on ports of its own, so it
 * runs beside `npm run dev`. Not at the same time as the browser tests: both use e2e/.data.
 *
 *   SHOTS=before npx playwright test -c e2e/visual/shots.config.ts
 *   SHOTS=after  npx playwright test -c e2e/visual/shots.config.ts -g "expert 1440"
 */
const root = fileURLToPath(new URL('../../', import.meta.url))
const site = 'test-results/visual-site'
const [api, web] = ['http://127.0.0.1:8010', 'http://127.0.0.1:5183']
Object.assign(process.env, { VETMIND_DEMO_SEED: '1', E2E_BACKEND_PORT: '8010', VETMIND_API_PROXY: api })

export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: /\.shots\.ts$/,
  projects: undefined,
  outputDir: `${root}test-results/visual`,
  reporter: 'list',
  retries: 0,
  fullyParallel: true,
  workers: 2,
  use: { ...base.use, baseURL: web, locale: 'tr-TR', trace: 'off', screenshot: 'off', contextOptions: { reducedMotion: 'reduce' } },
  webServer: [
    { command: 'node scripts/e2e-backend.mjs', url: `${api}/api/v1/health`, cwd: root, reuseExistingServer: false, timeout: 90_000 },
    // A build, because Vite allows one development server per checkout.
    { command: `npx vite build --outDir ${site} --emptyOutDir && npx vite preview --outDir ${site} --host 127.0.0.1 --port 5183 --strictPort`, url: web, cwd: root, reuseExistingServer: false, timeout: 90_000 },
  ],
})
