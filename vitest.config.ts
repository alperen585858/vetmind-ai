import { defineConfig } from 'vitest/config'
import { i18nSplit } from './vite.config'

export default defineConfig({
  // Unit tests read the whole Turkish catalog synchronously (no lazy part, #344).
  plugins: [i18nSplit(true)],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
