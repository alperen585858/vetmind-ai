import { describe, expect, it } from 'vitest'
import type { VetCase } from '../../../shared/types'
import { latestCases, latestReports, overviewCounts, pipelineStage } from './vetDashboardStats'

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

  it('lists newest reports and cases, skipping cancelled ones', () => {
    const a = mk({ id: 'a', status: 'onaylandi', reportAvailableAt: '2026-11-20T10:00:00Z', createdAt: '2026-11-01T10:00:00Z' })
    const b = mk({ id: 'b', status: 'onaylandi', reportAvailableAt: '2026-11-25T10:00:00Z', createdAt: '2026-11-02T10:00:00Z' })
    const c = mk({ id: 'c', status: 'iptal', createdAt: '2026-11-29T10:00:00Z' })
    expect(latestReports([a, b, c]).map((x) => x.id)).toEqual(['b', 'a'])
    expect(latestCases([a, b, c]).map((x) => x.id)).toEqual(['b', 'a'])
  })
})
