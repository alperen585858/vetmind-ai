import type { BackendHealth } from '../../../shared/api'
import type { CaseListCounts, CaseTrendDay } from '../../../shared/api/cases'
import type { BackendRadiologistPayoutLedger } from '../../../shared/types'

export type AdminStep = 'preparing' | 'review' | 'approved' | 'problem'

/** Every case in one of four places; cancelled drafts are nobody's work and stay out. */
export function adminSteps(counts: CaseListCounts): Record<AdminStep, number> {
  const out: Record<AdminStep, number> = { preparing: 0, review: 0, approved: 0, problem: 0 }
  for (const [status, n] of Object.entries(counts.by_status)) {
    if (status === 'cancelled') continue
    if (status === 'approved') out.approved += n
    else if (status === 'failed' || status === 'rejected') out.problem += n
    else if (status === 'awaiting_review' || status === 'revision_requested' || status === 'manual_review') out.review += n
    else out.preparing += n
  }
  return out
}

export type AdminTodo = { kind: 'overdue' | 'failed' | 'payout' | 'search'; count: number; amount?: number; people?: number; to: string }

/** What needs the admin, most pressing first. A source that did not load (null) adds nothing. */
export function adminTodos(
  counts: CaseListCounts | null,
  payouts: BackendRadiologistPayoutLedger | null,
  health: BackendHealth | null,
): AdminTodo[] {
  const out: AdminTodo[] = []
  if (counts?.overdue) out.push({ kind: 'overdue', count: counts.overdue, to: '/radyologlarim?bolum=atama' })
  const failed = counts?.by_status.failed ?? 0
  if (failed) out.push({ kind: 'failed', count: failed, to: '/sistem' })
  if (payouts?.total_unpaid_cases) {
    out.push({
      kind: 'payout',
      count: payouts.total_unpaid_cases,
      amount: payouts.total_amount_owed,
      people: payouts.radiologists.filter((r) => r.unpaid_cases > 0).length,
      to: '/radyologlarim',
    })
  }
  if (health?.rag_embedding?.fell_back) out.push({ kind: 'search', count: 1, to: '/sistem' })
  return out
}

/** Cases that came in on the days the server counted, and how many of those are approved by now. */
export function weekTotals(days: Pick<CaseTrendDay, 'created' | 'approved'>[]): { created: number; approved: number } {
  return days.reduce((sum, d) => ({ created: sum.created + d.created, approved: sum.approved + d.approved }), { created: 0, approved: 0 })
}

/** Which greeting fits the hour. */
export function dayPart(hour: number): 'night' | 'morning' | 'day' | 'evening' {
  if (hour < 5) return 'night'
  if (hour < 12) return 'morning'
  return hour < 18 ? 'day' : 'evening'
}
