import type { VetCase } from '../../../shared/types'

export type PipelineStage = 'draft' | 'ai' | 'review' | 'ready' | 'shared'

/** Where a case is on the way from the vet's draft to a report shared with the owner. */
export function pipelineStage(c: VetCase): PipelineStage | null {
  switch (c.status) {
    case 'taslak':
      return 'draft'
    case 'isleniyor':
    case 'ai_analizi':
    case 'analiz_basarisiz':
      return 'ai'
    case 'uzman_incelemesinde':
    case 'revizyon':
    case 'manuel_inceleme':
      return 'review'
    case 'onaylandi':
      return c.reportDeliveredAt ? 'shared' : 'ready'
    default:
      return null
  }
}

export type OverviewStep = 'preparing' | 'review' | 'ready' | 'shared'

/** Dashboard overview: draft and AI analysis are shown together as "preparing". */
export function overviewCounts(cases: VetCase[]): Record<OverviewStep, number> {
  const out = { preparing: 0, review: 0, ready: 0, shared: 0 }
  for (const c of cases) {
    const stage = pipelineStage(c)
    if (stage === 'draft' || stage === 'ai') out.preparing += 1
    else if (stage) out[stage] += 1
  }
  return out
}

/** Approved reports, newest first. */
export function latestReports(cases: VetCase[], limit = 4): VetCase[] {
  const at = (c: VetCase) => Date.parse(c.reportAvailableAt ?? c.approvedAt ?? c.createdAt) || 0
  return cases
    .filter((c) => c.status === 'onaylandi')
    .sort((a, b) => at(b) - at(a))
    .slice(0, limit)
}

/** Newest cases, cancelled ones left out. */
export function latestCases(cases: VetCase[], limit = 5): VetCase[] {
  return cases
    .filter((c) => c.status !== 'iptal')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit)
}
