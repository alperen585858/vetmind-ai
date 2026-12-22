import type { TranslateFn } from '../../i18n'
import { demoAccountName } from '../auth/session'
import type { TimelineEvent } from '../types'

export type ActivityEvent = { event_id: string; kind: string; actor_subject: string; at: string; detail?: string | null }

export type TimelineRow = {
  key: string
  at: string
  label: string
  by: string
  tone: 'status' | 'action'
  /** Activity kind (``status`` for record milestones). */
  kind: string
}

/** Activity kinds with a translated label (cases.activity.<kind>); others show the raw kind. */
const ACTIVITY_KINDS = new Set([
  'case_message',
  'ai_chat',
  'clinical_note',
  'internal_note',
  'info_request_opened',
  'info_request_answered',
  'info_request_closed',
  'document_attached',
  'owner_contact_updated',
  'classification_updated',
  'case_cancelled',
  'report_delivered',
  'ai_regenerated',
  'vet_report_email_sent',
  'review_reminder',
  'radiologist_assigned',
  'radiologist_reassigned',
  'radiologist_unassigned',
  'report_approved',
  'critical_finding',
  'critical_acknowledged',
  'critical_withdrawn',
  'follow_up_planned',
  'follow_up_dismissed',
  'follow_up_reopened',
  'outcome_recorded',
  'critical_email_sent',
  'peer_review_assigned',
  'peer_review_completed',
])

/** Who did it (#69): the person's name where known, "System" for automatic steps. */
export function actorName(subject: string | undefined, t: TranslateFn): string {
  const s = (subject ?? '').trim()
  if (!s || s === 'system' || s === 'Sistem' || s === 'anonymous') return t('cases.detail.actorSystem')
  return demoAccountName(s) ?? s
}

/** Second reads are radiologist QA: never shown to the referring vet (the API filters it too). */
export function visibleActivity(activity: ActivityEvent[], role: string | null | undefined): ActivityEvent[] {
  if (role === 'expert' || role === 'clinic_owner' || role === 'admin') return activity
  return activity.filter((e) => !e.kind.startsWith('peer_review'))
}

function milestoneLabel(m: TimelineEvent, t: TranslateFn): string {
  const label = m.label.startsWith('caseLog.') ? t(m.label, m.params) : m.label
  return m.detail ? `${label} — ${m.detail}` : label
}

/**
 * #69/#73: the case's single timeline, shown on the History tab. Status milestones from the
 * record and the real activity events, oldest first; ties keep their original order.
 */
export function buildCaseTimeline(milestones: TimelineEvent[], activity: ActivityEvent[], t: TranslateFn): TimelineRow[] {
  const rows: TimelineRow[] = [
    ...milestones.map((m, i) => ({
      key: `m-${i}`,
      at: m.date,
      label: milestoneLabel(m, t),
      by: actorName(m.by, t),
      tone: 'status' as const,
      kind: 'status',
    })),
    ...activity.map((e) => ({
      key: e.event_id,
      at: e.at,
      label: (ACTIVITY_KINDS.has(e.kind) ? t(`cases.activity.${e.kind}`) : e.kind) +
        ((e.kind === 'classification_updated' || e.kind === 'radiologist_reassigned') && e.detail ? ` — ${e.detail}` : ''),
      by: actorName(e.actor_subject, t),
      tone: 'action' as const,
      kind: e.kind,
    })),
  ]
  return rows
    .map((row, index) => ({ row, index, ms: Date.parse(row.at) }))
    .sort((a, b) => (Number.isNaN(a.ms) || Number.isNaN(b.ms) ? 0 : a.ms - b.ms) || a.index - b.index)
    .map(({ row }) => row)
}
