import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fmtDate } from './format'

describe('fmtDate', () => {
  beforeEach(() => { vi.stubEnv('TZ', 'Europe/Istanbul') })
  afterEach(() => { vi.unstubAllEnvs() })

  it('shows a server timestamp in local time, not in UTC', () => {
    expect(fmtDate('2026-12-21T11:08:26.454474Z')).toBe('21 Ara 2026 · 14:08')
    expect(fmtDate('2026-12-21T11:08:26+00:00')).toBe('21 Ara 2026 · 14:08')
    expect(fmtDate('2026-12-21T22:30:00Z')).toBe('22 Ara 2026 · 01:30')
  })

  it('leaves a bare date and a stamp that is already local as they are', () => {
    expect(fmtDate('2026-12-21')).toBe('21 Ara 2026')
    expect(fmtDate('2026-12-21 14:08')).toBe('21 Ara 2026 · 14:08')
    expect(fmtDate('2026-12-21T14:08')).toBe('21 Ara 2026 · 14:08')
    expect(fmtDate(undefined)).toBe('—')
  })
})
