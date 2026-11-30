import { useEffect, useMemo, useState } from 'react'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import {
  BellRing,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileText,
  Flag,
  History,
  MessageSquare,
  Paperclip,
  Sparkles,
  UserCheck,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { ReportVersionCompare } from '../../../shared/ui/ReportVersionCompare'
import { fmtDate } from '../../../shared/lib/format'
import { listCaseActivity } from '../../../shared/api'
import type { VetCase } from '../../../shared/types'
import { buildCaseTimeline, type ActivityEvent } from '../lib/caseTimeline'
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
  if (kind === 'radiologist_assigned') return { Icon: UserCheck, cls: 'bg-indigo-100 text-indigo-700' }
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
  const nav = useLocalizedNavigate()
  const formatDuration = (ms: number) => formatHours(Math.max(0, ms) / 3_600_000, t)
  const versions = c.reportVersions ?? []
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  useEffect(() => {
    const key = c.backendCaseId || c.id
    if (!key.startsWith('case-')) {
      setActivity([])
      return
    }
    void listCaseActivity(key)
      .then(setActivity)
      .catch(() => setActivity([]))
  }, [c.backendCaseId, c.id])
  const timeline = useMemo(() => buildCaseTimeline(c.timeline, activity, t), [c.timeline, activity, t])
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('cases.detail.reportVersions')} subtitle={t('cases.detail.reportVersionsSub')} icon={<History className="h-5 w-5" />} />
        {versions.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">
            {t('cases.detail.noVersionsYet')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {versions
              .slice()
              .sort((a, b) => b.version - a.version)
              .map((v) => (
                <li key={v.version} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm">
                    <p className="font-semibold text-navy-900">
                      v{v.version}
                      {v.is_current ? ` · ${t('cases.detail.current')}` : ''}
                      {v.immutable ? ' · kilitli' : ''}
                    </p>
                    <p className="text-xs text-slate-500">
                      {v.status} · {v.expert_review_status}
                      {v.reviewed_by ? ` · ${v.reviewed_by}` : ''} · {fmtDate(v.updated_at, locale)}
                    </p>
                    {v.revision_notes && <p className="mt-1 text-xs text-slate-600">{v.revision_notes}</p>}
                    <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                      {v.source_kind} · {v.model_id}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={v.status !== 'approved'}
                    onClick={() => nav(`/raporlar/${c.id}?version=${v.version}`)}
                  >
                    {v.status === 'approved' ? t('cases.detail.viewPdf') : t('cases.detail.readOnly')}
                  </Button>
                </li>
              ))}
          </ul>
        )}
      </Card>
      {c.fromBackend ? <ReportVersionCompare caseId={c.id} versions={versions} /> : null}
      <Card>
        <CardHeader title={t('cases.detail.progressDelivery')} icon={<ClipboardList className="h-5 w-5" />} />
        <dl className="grid gap-2 px-5 py-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-slate-500">{t('cases.detail.reportReady')}</dt>
            <dd className="font-medium text-navy-900">{c.reportAvailableAt ? fmtDate(c.reportAvailableAt, locale) : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{t('cases.detail.delivered')}</dt>
            <dd className="font-medium text-navy-900">{c.reportDeliveredAt ? fmtDate(c.reportDeliveredAt, locale) : '—'}</dd>
          </div>
          {/* Owners do not sign in (#67), so "viewed" is gone; the vet's report e-mail is shown. */}
          <div>
            <dt className="text-xs text-slate-500">{t('cases.detail.emailSent')}</dt>
            <dd className="font-medium text-navy-900">{emailStatusLabel(c.vetEmailDeliveryStatus, t)}</dd>
          </div>
        </dl>
      </Card>
      <Card>
        <CardHeader title={t('cases.detail.statusTimeline')} subtitle={t('cases.detail.activityTimelineSub')} icon={<History className="h-5 w-5" />} />
        {timeline.length > 1 ? (
          <p className="flex items-center gap-1.5 border-b border-slate-100 px-5 py-2.5 text-xs text-slate-500">
            <Clock className="h-3.5 w-3.5" aria-hidden />
            {t('cases.detail.timelineTotal', { time: formatDuration(Date.parse(timeline[timeline.length - 1].at) - Date.parse(timeline[0].at)) })}
          </p>
        ) : null}
        <ol className="relative px-5 py-4" data-testid="case-timeline">
          {timeline.length === 0 ? <li className="text-sm text-slate-500">{t('cases.detail.noEntries')}</li> : null}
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
    </div>
  )
}
