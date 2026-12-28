import { useEffect, useMemo, useState } from 'react'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import {
  BellRing,
  CheckCircle2,
  Clock,
  FileText,
  Flag,
  History,
  MessageSquare,
  Paperclip,
  Sparkles,
  UserCheck,
  XCircle,
  type LucideIcon, AlertOctagon, CalendarClock, ScanEye } from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { ReportVersionCompare } from '../../../shared/ui/ReportVersionCompare'
import { fmtDate } from '../../../shared/lib/format'
import { listCaseActivity } from '../../../shared/api'
import type { VetCase } from '../../../shared/types'
import { buildCaseTimeline, visibleActivity, type ActivityEvent } from '../../../shared/lib/caseTimeline'
import { formatHours } from '../../../shared/lib/formatHours'

function emailStatusLabel(status: VetCase['vetEmailDeliveryStatus'], t: (k: string) => string): string {
  if (status === 'sent') return t('reportEmail.sent')
  if (status === 'failed') return t('reportEmail.failed')
  if (status === 'not_configured') return t('reportEmail.notConfigured')
  if (status) return t('reportEmail.skipped')
  return '—'
}

/** Icon and colour for one timeline step. */
function timelineIcon(kind: string, tone: 'status' | 'action'): { Icon: LucideIcon; cls: string } {
  if (kind === 'review_reminder') return { Icon: BellRing, cls: 'bg-amber-100 text-amber-700' }
  if (kind === 'critical_finding') return { Icon: AlertOctagon, cls: 'bg-rose-100 text-rose-700' }
  if (kind === 'critical_email_sent') return { Icon: AlertOctagon, cls: 'bg-rose-50 text-rose-600' }
  if (kind === 'critical_acknowledged') return { Icon: CheckCircle2, cls: 'bg-rose-50 text-rose-700' }
  if (kind === 'critical_withdrawn') return { Icon: XCircle, cls: 'bg-slate-100 text-slate-600' }
  if (kind.startsWith('peer_review')) return { Icon: ScanEye, cls: 'bg-indigo-50 text-indigo-700' }
  if (kind.startsWith('follow_up')) return { Icon: CalendarClock, cls: 'bg-teal-100 text-teal-700' }
  if (kind === 'radiologist_assigned' || kind === 'radiologist_reassigned' || kind === 'radiologist_unassigned') return { Icon: UserCheck, cls: 'bg-indigo-100 text-indigo-700' }
  if (kind === 'report_delivered' || kind === 'vet_report_email_sent' || kind === 'report_approved') return { Icon: CheckCircle2, cls: 'bg-emerald-100 text-emerald-700' }
  if (kind === 'case_cancelled') return { Icon: XCircle, cls: 'bg-rose-100 text-rose-700' }
  if (kind === 'case_message' || kind.startsWith('info_request')) return { Icon: MessageSquare, cls: 'bg-sky-100 text-sky-700' }
  if (kind === 'document_attached') return { Icon: Paperclip, cls: 'bg-slate-100 text-slate-600' }
  if (kind === 'ai_chat' || kind === 'ai_regenerated') return { Icon: Sparkles, cls: 'bg-violet-100 text-violet-700' }
  if (kind.endsWith('_note')) return { Icon: FileText, cls: 'bg-slate-100 text-slate-600' }
  if (tone === 'status') return { Icon: Flag, cls: 'bg-teal-100 text-teal-700' }
  return { Icon: Clock, cls: 'bg-slate-100 text-slate-600' }
}

export function CaseHistoryPanel({ c }: { c: VetCase }) {
  const { t, locale } = useLocale()
  const { role } = useApp()
  const nav = useLocalizedNavigate()
  const formatDuration = (ms: number) => formatHours(Math.max(0, ms) / 3_600_000, t)
  const versions = c.reportVersions ?? []
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  // A failed load is said, not shown as an empty history; another case's events never linger.
  const [activityFailed, setActivityFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const key = c.backendCaseId || c.id
    setActivity([])
    setActivityFailed(false)
    if (!key.startsWith('case-')) return
    let live = true
    void listCaseActivity(key)
      .then((rows) => {
        if (live) setActivity(rows)
      })
      .catch(() => {
        if (live) setActivityFailed(true)
      })
    return () => {
      live = false
    }
  }, [c.backendCaseId, c.id, attempt])
  const timeline = useMemo(() => buildCaseTimeline(c.timeline, visibleActivity(activity, role), t), [c.timeline, activity, role, t])
  const statusLabel = (st: string) => {
    const key = `historyTab.status.${st}`
    const label = t(key)
    return label === key ? st : label
  }
  const STATUS_TONE: Record<string, string> = {
    approved: 'bg-emerald-50 text-emerald-700',
    awaiting_review: 'bg-amber-50 text-amber-700',
    rejected: 'bg-rose-50 text-rose-700',
    revision_requested: 'bg-sky-50 text-sky-700',
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('docsTab.whatHappened')} icon={<History className="h-5 w-5" />} />
        {timeline.length > 1 ? (
          <p className="flex items-center gap-1.5 border-b border-slate-100 px-5 py-2.5 text-xs text-slate-500">
            <Clock className="h-3.5 w-3.5" aria-hidden />
            {t('cases.detail.timelineTotal', { time: formatDuration(Date.parse(timeline[timeline.length - 1].at) - Date.parse(timeline[0].at)) })}
          </p>
        ) : null}
        {activityFailed ? (
          <div role="alert" className="mx-5 mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>{t('cases.detail.activityFailed')}</span>
            <Button size="sm" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
              {t('common.retry')}
            </Button>
          </div>
        ) : null}
        <ol className="relative px-5 py-4" data-testid="case-timeline">
          {timeline.length === 0 && !activityFailed ? <li className="text-sm text-slate-500">{t('cases.detail.noEntries')}</li> : null}
          {timeline.map((row, i) => {
            const last = i === timeline.length - 1
            const { Icon, cls } = timelineIcon(row.kind, row.tone)
            const gap = i > 0 ? Date.parse(row.at) - Date.parse(timeline[i - 1].at) : NaN
            return (
              <li key={row.key} className="relative flex gap-3 pb-5 last:pb-0">
                {!last && <span className="absolute left-[13px] top-8 h-[calc(100%-1.5rem)] w-px bg-slate-200" />}
                <span
                  className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-2 ring-white ${cls} ${
                    last ? 'shadow-[0_0_0_3px_rgba(20,184,166,0.25)]' : ''
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden />
                </span>
                <div className="min-w-0 pt-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-navy-900">
                    {row.label}
                    {gap >= 60_000 ? (
                      <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                        +{formatDuration(gap)}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-xs text-slate-500">
                    {fmtDate(row.at, locale)} · {row.by}
                  </p>
                </div>
              </li>
            )
          })}
        </ol>
      </Card>

      <Card>
        <CardHeader title={t('cases.detail.reportVersions')} icon={<FileText className="h-5 w-5" />} />
        {versions.length === 0 ? (
          <p className="px-5 pb-4 text-sm text-slate-500">{t('cases.detail.noVersionsYet')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {versions
              .slice()
              .sort((a, b) => b.version - a.version)
              .map((v) => (
                <li key={v.version} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0 text-sm">
                    <p className="flex flex-wrap items-center gap-2 font-medium text-navy-900">
                      {t('historyTab.version', { n: v.version })}
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[v.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {statusLabel(v.status)}
                      </span>
                      {v.is_current && versions.length > 1 ? (
                        <span className="text-xs font-normal text-slate-500">{t('docsTab.latest')}</span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {[v.reviewed_by, fmtDate(v.updated_at, locale)].filter(Boolean).join(' · ')}
                    </p>
                    {/* Only the specialist's own note; system notes ("Pipeline draft generated.") stay hidden. */}
                    {v.revision_notes && v.status !== 'awaiting_review' && v.status !== 'draft' ? (
                      <p className="mt-1 text-xs text-slate-600">{v.revision_notes}</p>
                    ) : null}
                  </div>
                  {v.status === 'approved' ? (
                    <Button size="sm" variant="secondary" onClick={() => nav(`/raporlar/${c.id}?version=${v.version}`)}>
                      {t('docsTab.openReport')}
                    </Button>
                  ) : null}
                </li>
              ))}
          </ul>
        )}
        {c.reportAvailableAt ? (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            {[
              t('docsTab.readyAt', { date: fmtDate(c.reportAvailableAt, locale) }),
              c.vetEmailDeliveryStatus ? emailStatusLabel(c.vetEmailDeliveryStatus, t) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
      </Card>
      {c.fromBackend && versions.length > 1 ? <ReportVersionCompare caseId={c.id} versions={versions} /> : null}
    </div>
  )
}
