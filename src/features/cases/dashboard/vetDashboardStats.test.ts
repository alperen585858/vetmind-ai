import { describe, expect, it } from 'vitest'
import type { VetCase } from '../../../shared/types'
import { latestCases, overviewCounts, pipelineStage, speciesMix, weeklySent, wholePercents } from './vetDashboardStats'

const mk = (over: Partial<VetCase>): VetCase =>
  ({ id: over.id ?? Math.random().toString(36), status: 'taslak', createdAt: '2026-11-30T10:00:00', ...over }) as VetCase

describe('vet dashboard stats', () => {
  it('puts each status on its pipeline step', () => {
    expect(pipelineStage(mk({ status: 'taslak' }))).toBe('draft')
    expect(pipelineStage(mk({ status: 'analiz_basarisiz' }))).toBe('ai')
    expect(pipelineStage(mk({ status: 'revizyon' }))).toBe('review')
    expect(pipelineStage(mk({ status: 'onaylandi' }))).toBe('ready')
    expect(pipelineStage(mk({ status: 'onaylandi', reportDeliveredAt: '2026-11-30T12:00:00' }))).toBe('shared')
    expect(pipelineStage(mk({ status: 'iptal' }))).toBeNull()
  })

  it('groups draft and AI analysis as preparing', () => {
    const counts = overviewCounts([
      mk({ status: 'taslak' }),
      mk({ status: 'ai_analizi' }),
      mk({ status: 'analiz_basarisiz' }),
      mk({ status: 'uzman_incelemesinde' }),
      mk({ status: 'onaylandi' }),
      mk({ status: 'iptal' }),
    ])
    expect(counts).toEqual({ preparing: 3, review: 1, ready: 1, shared: 0 })
  })

  it('lists newest cases, skipping cancelled ones', () => {
    const a = mk({ id: 'a', createdAt: '2026-11-01T10:00:00Z' })
    const b = mk({ id: 'b', createdAt: '2026-11-02T10:00:00Z' })
    const c = mk({ id: 'c', status: 'iptal', createdAt: '2026-11-29T10:00:00Z' })
    expect(latestCases([a, b, c]).map((x) => x.id)).toEqual(['b', 'a'])
  })

  it('counts cases per week and per species', () => {
    const now = new Date(2026, 10, 30, 12) // Monday 30 Nov
    const weeks = weeklySent(
      [
        mk({ createdAt: new Date(2026, 10, 30, 9).toISOString(), patient: { species: 'Köpek' } as VetCase['patient'] }),
        mk({ createdAt: new Date(2026, 10, 25, 9).toISOString(), patient: { species: 'Kedi' } as VetCase['patient'] }),
        mk({ createdAt: new Date(2026, 10, 24, 9).toISOString(), status: 'iptal' }),
        mk({ createdAt: new Date(2026, 5, 1).toISOString() }),
      ],
      4,
      now,
    )
    expect(weeks.map((w) => w.count)).toEqual([0, 0, 1, 1])
    expect(
      speciesMix([
        mk({ patient: { species: 'Köpek' } as VetCase['patient'] }),
        mk({ patient: { species: 'Kedi' } as VetCase['patient'] }),
        mk({ patient: { species: 'Tavşan' } as unknown as VetCase['patient'] }),
      ]),
    ).toEqual({ dog: 1, cat: 1, other: 1 })
  })
})

describe('wholePercents', () => {
  it('always adds up to 100', () => {
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33])
    expect(wholePercents([5, 3, 3]).reduce((a, b) => a + b, 0)).toBe(100)
    expect(wholePercents([5, 3, 3])).toEqual([46, 27, 27])
  })
  it('handles an empty set', () => {
    expect(wholePercents([0, 0])).toEqual([0, 0])
  })
})
