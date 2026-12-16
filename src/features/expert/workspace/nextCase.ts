import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import type { BackendCaseSummary } from '../../../shared/types'
import { sortWorklist } from '../ExpertWorklistTable'

/** Cases that still wait for a review, least time left first within each priority. */
export function waitingInOrder(rows: BackendCaseSummary[]): BackendCaseSummary[] {
  const waiting = new Map(rows.filter((r) => r.status === 'awaiting_review').map((r) => [r.case_id, r]))
  return sortWorklist([...waiting.values()].map(summaryToVetCase), 'urgent').flatMap((c) => waiting.get(c.id) ?? [])
}

/** Neighbours of the open case in that order. A case that no longer waits has only a next one. */
export function worklistNeighbours(rows: BackendCaseSummary[], caseKey: string | undefined) {
  const order = waitingInOrder(rows)
  const at = order.findIndex((r) => r.case_id === caseKey)
  return { prev: at > 0 ? order[at - 1] : null, next: order[at + 1] ?? null }
}

/** What to offer after `caseKey` was approved. */
export function afterApproval(rows: BackendCaseSummary[], caseKey: string) {
  const others = waitingInOrder(rows).filter((r) => r.case_id !== caseKey)
  return { next: others[0] ?? null, waiting: others.length }
}
