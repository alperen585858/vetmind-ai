import type { TranslateFn } from '../../i18n'

/**
 * Router state that "Send follow-up study" hands to the new-case page, so the vet does not
 * retype why the specialist asked for the control. It travels in history state, never in the URL.
 */
export type FollowUpPrefill = { followUpOf: string; followUpReason?: string }

export function readFollowUpPrefill(state: unknown): FollowUpPrefill | null {
  if (!state || typeof state !== 'object') return null
  const s = state as Record<string, unknown>
  if (typeof s.followUpOf !== 'string' || !s.followUpOf.trim()) return null
  const reason = typeof s.followUpReason === 'string' ? s.followUpReason.trim().slice(0, 500) : ''
  return { followUpOf: s.followUpOf.trim().slice(0, 40), ...(reason ? { followUpReason: reason } : {}) }
}

/** The complaint line the new case starts with; the vet can change or delete it. */
export function followUpComplaint(p: FollowUpPrefill, t: TranslateFn): string {
  return p.followUpReason
    ? t('newCase.followUpComplaintReason', { no: p.followUpOf, reason: p.followUpReason })
    : t('newCase.followUpComplaint', { no: p.followUpOf })
}
