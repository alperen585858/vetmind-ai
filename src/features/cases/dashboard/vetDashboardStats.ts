import type { VetCase } from '../../../shared/types'

export type OverviewStep = 'preparing' | 'review' | 'ready' | 'shared'

/** Who has the case now, in words; ``reader``: the text names the assigned radiologist. */
export function waitingText(c: Pick<VetCase, 'status' | 'assignedReviewerId'>): { key: string; reader: boolean } {
  if (c.status === 'isleniyor' || c.status === 'ai_analizi') return { key: 'dashboard.onTheWayAi', reader: false }
  if (c.status === 'revizyon') return { key: 'dashboard.onTheWayRevision', reader: false }
  return c.assignedReviewerId ? { key: 'dashboard.onTheWayReading', reader: true } : { key: 'dashboard.onTheWayWaiting', reader: false }
}
