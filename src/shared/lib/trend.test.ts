import { describe, expect, it } from 'vitest'
import { trendPoints } from './trend'
import type { TranslateFn } from '../../i18n'

const t = ((key: string) => key) as unknown as TranslateFn

// #368: the dashboards' chart comes from the server's per-day counts.
describe('trendPoints', () => {
  const now = new Date(2026, 11, 17, 15, 0) // local time

  it('shows the last seven local days, empty before the counts arrive', () => {
    const points = trendPoints(null, t, 7, now)
    expect(points.map((p) => p.key)).toEqual([
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
    ])
    expect(points.every((p) => p.yeni === 0 && p.tamamlanan === 0 && p.inceleme === 0)).toBe(true)
    expect(points[6].label).toBe('17 format.month12')
  })

  it('places each server day on its own point and ignores days outside the window', () => {
    const points = trendPoints(
      [
        { day: '2026-12-17', created: 4, approved: 1, in_review: 2 },
        { day: '2026-12-11', created: 1, approved: 0, in_review: 1 },
        { day: '2026-12-01', created: 9, approved: 9, in_review: 0 },
      ],
      t,
      7,
      now,
    )
    expect(points[6]).toMatchObject({ yeni: 4, tamamlanan: 1, inceleme: 2 })
    expect(points[0]).toMatchObject({ yeni: 1, tamamlanan: 0, inceleme: 1 })
    expect(points.reduce((n, p) => n + p.yeni, 0)).toBe(5)
  })
})
