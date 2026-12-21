import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Turkish catalog in two parts (#344). ``src/i18n/tr.json`` stays the single source; the
 * sections the shell, sign-in and error texts use (``src/i18n/coreSections.json``) ship in the
 * entry, the rest is one lazy chunk loaded at start-up (see src/i18n/index.ts). Under test
 * the core part is the whole catalog, so unit tests need no loading step.
 */
export function i18nSplit(wholeInCore: boolean): Plugin {
  const file = (rel: string) => fileURLToPath(new URL(rel, import.meta.url))
  const trPath = file('./src/i18n/tr.json')
  const corePath = file('./src/i18n/coreSections.json')
  const ids = { core: 'virtual:i18n/tr-core', rest: 'virtual:i18n/tr-rest' }
  return {
    name: 'vetmind-i18n-split',
    resolveId(id) {
      return id === ids.core || id === ids.rest ? '\0' + id : null
    },
    load(id) {
      if (id !== '\0' + ids.core && id !== '\0' + ids.rest) return null
      this.addWatchFile(trPath)
      this.addWatchFile(corePath)
      const tr = JSON.parse(readFileSync(trPath, 'utf8')) as Record<string, unknown>
      const core = new Set(JSON.parse(readFileSync(corePath, 'utf8')) as string[])
      const wantCore = id === '\0' + ids.core
      const part = Object.fromEntries(
        Object.entries(tr).filter(([k]) => wholeInCore ? wantCore : core.has(k) === wantCore),
      )
      // JSON.parse of a string literal parses faster than an object literal of the same size.
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(part))})`
    },
  }
}

/**
 * Library chunks (issue #25). Pages are split with React.lazy (src/lib/lazyPage.ts); these
 * groups keep rarely-changing libraries in long-cached files and stop the bundler from
 * scattering icons into dozens of tiny chunks.
 *
 * Vite 8 bundles with Rolldown: a group also pulls in its modules' dependencies, so the
 * groups run in priority order. React is captured first; otherwise the charts group (recharts
 * imports React) would take React with it and charts would load on every page.
 */
const libraryGroups = [
  {
    name: 'react-vendor',
    test: /\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|cookie|set-cookie-parser)\//,
    priority: 40,
  },
  { name: 'icons', test: /\/node_modules\/lucide-react\//, priority: 30 },
  // recharts and its d3 helpers: only the dashboard / model performance pages need them.
  {
    name: 'charts',
    test: /\/node_modules\/(recharts|recharts-scale|react-smooth|victory-vendor|d3-[^/]+|internmap|decimal\.js-light)\//,
    priority: 20,
  },
  { name: 'dicom', test: /\/node_modules\/dicom-parser\//, priority: 10 },
]

export default defineConfig(({ mode }) => ({
  plugins: [react(), i18nSplit(mode === 'test')],
  build: {
    // No chunkSizeWarningLimit override: the default 500 KB warning is meaningful again.
    // First-load size is enforced by scripts/check-bundle.mjs (npm run check:bundle).
    rolldownOptions: {
      output: { codeSplitting: { groups: libraryGroups } },
    },
  },
  server: {
    // The page never imports from here. With a Python venv inside (35 000 files), watching it
    // kept the dev server busy for its first minute on Windows and E2E tests timed out.
    watch: { ignored: ['**/backend/**'] },
    proxy: {
      // VETMIND_API_PROXY lets a second dev stack (e.g. the vision backend) run side by side.
      '/api': process.env.VETMIND_API_PROXY || 'http://127.0.0.1:8000',
    },
  },
}))
