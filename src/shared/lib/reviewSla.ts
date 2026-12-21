/** Expert response SLA helpers. The server sets the due time per priority (VETMIND_SLA_HOURS;
 * default urgent/STAT = 24h, else = 48h); prefer the case's own window when it is known. */

export type SlaTone = 'ok' | 'warn' | 'critical' | 'overdue' | 'none'

/** Dashboard / worklist “süresi az kalan” bucket (broader than notify threshold). */
export const SLA_ATTENTION_WITHIN_MS = 12 * 3_600_000

/** Hours between the start of the wait and the due time, as the server set them. */
export function slaWindowHours(
  awaitingSince: string | null | undefined,
  dueAt: string | null | undefined,
  priority?: string | null,
): number {
  const start = awaitingSince ? Date.parse(awaitingSince) : NaN
  const due = dueAt ? Date.parse(dueAt) : NaN
  if (!Number.isNaN(start) && !Number.isNaN(due) && due > start) {
    return Math.round(((due - start) / 3_600_000) * 10) / 10
  }
  return slaHoursForPriority(priority)
}

/**
 * The promised window of this case as the server set it: from when it started waiting to its due
 * time (the server's hours may differ from the 24 / 48 defaults). Defaults by priority otherwise.
 */
export function slaHoursForCase(c: { awaitingReviewSince?: string; reviewDueAt?: string; priority?: string | null }): number {
  const since = c.awaitingReviewSince ? Date.parse(c.awaitingReviewSince) : NaN
  const due = c.reviewDueAt ? Date.parse(c.reviewDueAt) : NaN
  if (!Number.isNaN(since) && !Number.isNaN(due) && due > since) {
    const hours = (due - since) / 3_600_000
    return hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10
  }
  return slaHoursForPriority(c.priority)
}

export function slaHoursForPriority(priority: string | undefined | null): number {
  if (priority === 'STAT' || priority === 'Acil' || priority === 'stat' || priority === 'urgent') {
    return 24
  }
  return 48
}

export function remainingMs(reviewDueAt: string | null | undefined, now = Date.now()): number | null {
  if (!reviewDueAt) return null
  const due = Date.parse(reviewDueAt)
  if (Number.isNaN(due)) return null
  return due - now
}

export function slaTone(reviewDueAt: string | null | undefined, now = Date.now()): SlaTone {
  const rem = remainingMs(reviewDueAt, now)
  if (rem == null) return 'none'
  if (rem <= 0) return 'overdue'
  const hours = rem / 3_600_000
  if (hours <= 2) return 'critical'
  if (hours <= 6) return 'warn'
  return 'ok'
}

/** Cases the expert should jump to first: overdue or ≤12h left. */
export function isSlaAttention(reviewDueAt: string | null | undefined, now = Date.now()): boolean {
  const rem = remainingMs(reviewDueAt, now)
  if (rem == null) return false
  return rem <= SLA_ATTENTION_WITHIN_MS
}

export function compareBySlaUrgency(
  aDue: string | null | undefined,
  bDue: string | null | undefined,
  now = Date.now(),
): number {
  const a = remainingMs(aDue, now)
  const b = remainingMs(bDue, now)
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return a - b
}

export type SlaFormatLabels = {
  overdue?: string
  hoursMins?: (h: number, m: number) => string
  minsOnly?: (m: number) => string
  remainingSuffix?: string
  /** "2 gün 3 sa gecikti": how late an overdue case is. Without it: just ``overdue``. */
  overdueBy?: (late: string) => string
  daysHours?: (d: number, h: number) => string
  daysOnly?: (d: number) => string
}

/** Duration as days+hours from a day up, else hours+minutes / minutes. */
function durationLabel(ms: number, labels?: SlaFormatLabels): string {
  const totalMin = Math.max(1, Math.floor(ms / 60_000))
  const d = Math.floor(totalMin / 1440)
  const h = Math.floor((totalMin % 1440) / 60)
  const m = totalMin % 60
  if (d > 0) {
    if (h === 0) return labels?.daysOnly?.(d) ?? `${d} gün`
    return labels?.daysHours?.(d, h) ?? `${d} gün ${h} sa`
  }
  if (h > 0) return labels?.hoursMins?.(h, m) ?? `${h} sa ${m} dk`
  return labels?.minsOnly?.(m) ?? `${m} dk`
}

/** Build SLA labels from `t('cases.detail.sla*')` keys. */
export function slaLabelsFromT(t: (key: string, params?: Record<string, string | number>) => string): SlaFormatLabels {
  return {
    overdue: t('cases.detail.slaOverdue'),
    hoursMins: (h, m) => t('cases.detail.slaHoursMins', { h, m }),
    minsOnly: (m) => t('cases.detail.slaMins', { m }),
    remainingSuffix: t('cases.detail.slaRemainingSuffix'),
    overdueBy: (late) => t('cases.detail.slaOverdueBy', { late }),
    daysHours: (d, h) => t('cases.detail.slaDaysHours', { d, h }),
    daysOnly: (d) => t('cases.detail.slaDays', { d }),
  }
}

export function formatSlaRemaining(
  reviewDueAt: string | null | undefined,
  now = Date.now(),
  labels?: SlaFormatLabels,
): string {
  const rem = remainingMs(reviewDueAt, now)
  if (rem == null) return '—'
  if (rem <= 0) {
    if (labels?.overdueBy) return labels.overdueBy(durationLabel(-rem, labels))
    return labels?.overdue ?? 'Süresi geçmiş'
  }
  const label = durationLabel(rem, labels)
  const suffix = labels?.remainingSuffix ?? 'kaldı'
  return `${label} ${suffix}`.trim()
}

export function slaBadgeClass(tone: SlaTone): string {
  switch (tone) {
    case 'overdue':
    case 'critical':
      return 'bg-rose-600 text-white ring-rose-700'
    case 'warn':
      return 'bg-amber-500 text-white ring-amber-600'
    case 'ok':
      return 'bg-slate-100 text-slate-700 ring-slate-200'
    default:
      return 'bg-slate-50 text-slate-500 ring-slate-200'
  }
}
