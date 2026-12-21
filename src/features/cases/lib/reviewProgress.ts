import type { VetCase } from '../../../shared/types'

/**
 * The caseStatusCard.now key for this case. While a specialist has the case, the vet sees
 * whether it still waits in line (and can be withdrawn) or the specialist has started on it.
 * Mirrors isWithdrawable in CaseCancelActions: started means reviewStartedAt is set.
 */
export function statusSentenceKey(c: Pick<VetCase, 'status' | 'reviewStartedAt'>): string {
  if (c.status === 'uzman_incelemesinde' || c.status === 'manuel_inceleme') {
    return c.reviewStartedAt ? `${c.status}_started` : `${c.status}_queued`
  }
  return c.status
}
