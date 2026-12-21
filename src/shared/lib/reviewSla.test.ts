import { createTranslator, loadLocale } from '../../i18n'
import { describe, expect, it } from 'vitest'
import {
  formatSlaRemaining,
  slaHoursForCase,
  slaLabelsFromT,
  isSlaAttention,
  remainingMs,
  slaHoursForPriority,
  slaTone,
  slaWindowHours,
} from './reviewSla'

describe('reviewSla', () => {
  it('maps priority to hours', () => {
    expect(slaHoursForPriority('STAT')).toBe(24)
    expect(slaHoursForPriority('Acil')).toBe(24)
    expect(slaHoursForPriority('Yüksek')).toBe(48)
    expect(slaHoursForPriority('Normal')).toBe(48)
  })

  it('marks overdue and critical tones', () => {
    const now = Date.parse('2026-10-29T12:00:00.000Z')
    expect(slaTone('2026-10-29T10:00:00.000Z', now)).toBe('overdue')
    expect(slaTone('2026-10-29T13:00:00.000Z', now)).toBe('critical')
    expect(slaTone('2026-10-29T16:00:00.000Z', now)).toBe('warn')
    expect(slaTone('2026-10-31T12:00:00.000Z', now)).toBe('ok')
  })

  it('formats remaining label', () => {
    const now = Date.parse('2026-10-29T12:00:00.000Z')
    expect(formatSlaRemaining('2026-10-29T14:30:00.000Z', now)).toContain('kaldı')
    expect(formatSlaRemaining('2026-10-29T10:00:00.000Z', now)).toBe('Süresi geçmiş')
    expect(remainingMs(undefined)).toBeNull()
  })

  it('says how late an overdue case is and uses days for long spans', async () => {
    await loadLocale('en')
    const now = Date.parse('2026-10-29T12:00:00.000Z')
    const tr = slaLabelsFromT(createTranslator('tr'))
    const en = slaLabelsFromT(createTranslator('en'))
    expect(formatSlaRemaining('2026-10-29T10:30:00.000Z', now, tr)).toBe('1 sa 30 dk gecikti')
    expect(formatSlaRemaining('2026-10-27T09:00:00.000Z', now, tr)).toBe('2 gün 3 sa gecikti')
    expect(formatSlaRemaining('2026-10-26T12:00:00.000Z', now, en)).toBe('3d overdue')
    expect(formatSlaRemaining('2026-10-31T11:00:00.000Z', now, tr)).toBe('1 gün 23 sa kaldı')
    expect(formatSlaRemaining('2026-10-29T12:20:00.000Z', now, tr)).toBe('20 dk kaldı')
  })

  it('flags attention within 12h', () => {
    const now = Date.parse('2026-10-29T12:00:00.000Z')
    expect(isSlaAttention('2026-10-29T20:00:00.000Z', now)).toBe(true)
    expect(isSlaAttention('2026-10-30T12:00:00.000Z', now)).toBe(false)
    expect(isSlaAttention('2026-10-29T10:00:00.000Z', now)).toBe(true)
  })
})

it('the SLA window comes from the case when both times are known', () => {
  expect(slaWindowHours('2026-12-01T10:00:00Z', '2026-12-01T14:00:00Z', 'STAT')).toBe(4)
  expect(slaWindowHours(undefined, '2026-12-01T14:00:00Z', 'STAT')).toBe(24)
  expect(slaWindowHours(null, null, 'Normal')).toBe(48)
})

describe('slaHoursForCase', () => {
  it('uses the window the server set, not the 24 / 48 defaults', () => {
    expect(slaHoursForCase({ awaitingReviewSince: '2026-12-21T08:00:00Z', reviewDueAt: '2026-12-21T12:00:00Z', priority: 'stat' })).toBe(4)
    expect(slaHoursForCase({ awaitingReviewSince: '2026-12-21T08:00:00Z', reviewDueAt: '2026-12-21T09:30:00Z' })).toBe(1.5)
  })

  it('falls back to the priority default without both times', () => {
    expect(slaHoursForCase({ reviewDueAt: '2026-12-21T12:00:00Z', priority: 'stat' })).toBe(24)
    expect(slaHoursForCase({ priority: 'normal' })).toBe(48)
    expect(slaHoursForCase({ awaitingReviewSince: 'x', reviewDueAt: 'y', priority: 'normal' })).toBe(48)
  })
})
