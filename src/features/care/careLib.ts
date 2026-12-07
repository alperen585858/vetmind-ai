import type { TranslateFn } from '../../i18n'
import type { BackendCriticalFinding, BackendFollowUpPlan } from '../../shared/types'
import type { CareFollowUpItem } from '../../shared/api/care'

/** The clinic still has to confirm this urgent result. */
export function criticalOpen(cf: BackendCriticalFinding | null | undefined): boolean {
  return Boolean(cf && !cf.acknowledged_at)
}

/** Whole days from ``today`` to a YYYY-MM-DD date (negative when it is in the past). */
export function daysUntil(dueDate: string, today = new Date()): number {
  const [y, m, d] = dueDate.split('-').map(Number)
  const due = Date.UTC(y, m - 1, d)
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((due - now) / 86_400_000)
}

/** "3 gün geçti" / "Bugün" / "5 gün kaldı". */
export function dueLabel(daysLeft: number, t: TranslateFn): string {
  if (daysLeft < 0) return t('care.followUp.overdue', { n: -daysLeft })
  if (daysLeft === 0) return t('care.followUp.dueToday')
  return t('care.followUp.dueIn', { n: daysLeft })
}

export function followUpOpen(plan: BackendFollowUpPlan | null | undefined): boolean {
  return Boolean(plan && !plan.dismissed_at)
}

/** Dashboard groups: due now (overdue + within a week) first, the rest under "planned". */
export function splitFollowUps(items: CareFollowUpItem[]): { due: CareFollowUpItem[]; later: CareFollowUpItem[] } {
  const sorted = [...items].sort((a, b) => a.due_date.localeCompare(b.due_date))
  return {
    due: sorted.filter((i) => i.state !== 'scheduled'),
    later: sorted.filter((i) => i.state === 'scheduled'),
  }
}

/** New-case link that starts from the same animal when the study is linked to a patient record. */
export function followUpStudyPath(patientId: string | null | undefined): string {
  return patientId ? `/vakalar/yeni?hasta=${encodeURIComponent(patientId)}` : '/vakalar/yeni'
}
