import type { TranslateFn } from '../../i18n'
import { demoAccountName } from '../auth/session'
import type { VetCase } from '../types'

/**
 * #77: name to show for a case's assigned expert. Never the e-mail prefix: the backend
 * display name, else the seeded demo account name, else a generic "Assigned expert".
 */
export function reviewerDisplay(
  c: Pick<VetCase, 'assignedReviewerId' | 'assignedReviewerName'>,
  t: TranslateFn,
): string {
  const id = c.assignedReviewerId?.trim()
  if (!id) return t('cases.unassigned')
  return c.assignedReviewerName?.trim() || demoAccountName(id) || t('cases.assignedExpert')
}

/** Two-letter avatar initials for a reviewer name, without titles ("Prof. Dr. Ahmet Demir" → "AD"). */
export function reviewerInitials(name: string): string {
  const parts = name
    .replace(/^((Prof|Doç|Dr|Uzm)\.\s*)+/i, '')
    .split(/\s+/)
    .filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toLocaleUpperCase('tr') || '?'
}

/** Name of the radiologist who approved the report: never the e-mail when a name is known. */
export function approverDisplay(
  c: Pick<VetCase, 'approvedBy' | 'assignedReviewerId' | 'assignedReviewerName'>,
  subject: string | undefined | null = c.approvedBy,
): string {
  const id = subject?.trim()
  if (!id) return ''
  if (c.assignedReviewerName?.trim() && c.assignedReviewerId?.trim().toLowerCase() === id.toLowerCase()) {
    return c.assignedReviewerName.trim()
  }
  return demoAccountName(id) || id
}
