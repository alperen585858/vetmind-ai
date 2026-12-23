import { useState } from 'react'
import type { FollowUpPrefill } from '../../shared/lib/followUpPrefill'
import { AlertOctagon, CalendarClock, CalendarPlus, CheckCircle2, FilePlus2, Loader2 } from 'lucide-react'
import { acknowledgeCritical, dismissFollowUp, reopenFollowUp, withdrawCritical } from '../../shared/api'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { fmtDate, fmtDateTimeLocal } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import type { VetCase } from '../../shared/types'
import { actorName } from '../../shared/lib/caseTimeline'
import { downloadCalendarFile } from './calendarFile'
import { criticalOpen, daysUntil, dueLabel, followUpOpen, followUpStudyPath } from './careLib'

/** Roles at the referring clinic: they confirm critical results and act on follow-ups. */
const REFERRING = new Set(['vet', 'clinic_owner', 'admin'])

/**
 * Case page: the radiologist's urgent result (until the clinic confirms it) and the
 * recommended follow-up study. Renders nothing when neither was set.
 */
export function CaseCareBanners({ c, onChanged }: { c: VetCase; onChanged: () => void }) {
  const { t, locale } = useLocale()
  const { role, pushToast } = useApp()
  const nav = useLocalizedNavigate()
  const [busy, setBusy] = useState<'ack' | 'dismiss' | 'reopen' | 'withdraw' | null>(null)
  const [dismissing, setDismissing] = useState(false)
  const [reason, setReason] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [withdrawReason, setWithdrawReason] = useState('')
  const caseKey = c.backendCaseId || c.id
  const canAct = REFERRING.has(role ?? '')
  const cf = c.criticalFinding
  const plan = c.followUp

  if (!cf && !plan) return null

  const ack = async () => {
    setBusy('ack')
    try {
      await acknowledgeCritical(caseKey)
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t('care.critical.ackFailed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(null)
    }
  }

  const dismiss = async () => {
    setBusy('dismiss')
    try {
      await dismissFollowUp(caseKey, reason)
      setDismissing(false)
      setReason('')
      pushToast({ tone: 'success', title: t('care.followUp.dismissed') })
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t('care.followUp.dismissFailed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(null)
    }
  }

  const withdraw = async () => {
    setBusy('withdraw')
    try {
      await withdrawCritical(caseKey, withdrawReason)
      setWithdrawing(false)
      setWithdrawReason('')
      pushToast({ tone: 'success', title: t('care.critical.withdrawn') })
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t('care.critical.withdrawFailed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(null)
    }
  }

  const reopen = async () => {
    setBusy('reopen')
    try {
      await reopenFollowUp(caseKey)
      pushToast({ tone: 'success', title: t('care.followUp.reopened') })
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t('care.followUp.reopenFailed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(null)
    }
  }

  const addToCalendar = (date: string) =>
    downloadCalendarFile(
      {
        uid: `follow-up-${caseKey}@vetmind`,
        date,
        title: t('care.followUp.calendarTitle', { name: c.patient.name }),
        description: [plan?.reason, `${window.location.origin}/vakalar/${c.id}`].filter(Boolean).join('\n'),
      },
      `kontrol-${date}.ics`,
    )

  return (
    <div className="space-y-3">
      {cf && criticalOpen(cf) ? (
        <section
          role="alert"
          className="vm-fade-up flex flex-wrap items-start gap-3 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3.5 text-rose-950"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-600 text-white">
            <AlertOctagon className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-display text-base font-bold">{t('care.critical.title')}</p>
            <p className="mt-0.5 text-sm font-medium">{cf.note}</p>
            <p className="mt-1 text-xs text-rose-800/80">
              {t('care.critical.body')} {t('care.critical.by', { name: actorName(cf.flagged_by, t), when: fmtDateTimeLocal(cf.flagged_at, locale) })}
            </p>
          </div>
          {canAct ? (
            <Button
              size="sm"
              variant="danger"
              disabled={busy !== null}
              icon={busy === 'ack' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              onClick={() => void ack()}
            >
              {busy === 'ack' ? t('care.critical.acking') : t('care.critical.ack')}
            </Button>
          ) : null}
        </section>
      ) : cf ? (
        <p className="flex items-center gap-2 rounded-xl bg-rose-50/60 px-3 py-2 text-xs text-rose-900 ring-1 ring-rose-100">
          <AlertOctagon className="h-3.5 w-3.5 shrink-0 text-rose-500" aria-hidden />
          <span className="min-w-0">
            <span className="font-semibold">{cf.note}</span> ·{' '}
            {t('care.critical.acked', { name: actorName(cf.acknowledged_by ?? undefined, t), when: fmtDateTimeLocal(cf.acknowledged_at, locale) })}
          </span>
        </p>
      ) : null}

      {cf && role === 'expert' ? (
        withdrawing ? (
          <div className="flex flex-wrap items-end gap-2 rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
            <label className="min-w-[14rem] flex-1 text-xs font-medium text-slate-600">
              {t('care.critical.withdrawReason')}
              <input
                autoFocus
                maxLength={300}
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
                className="mt-1 block w-full rounded-lg border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
              />
              <span className="mt-1 block font-normal text-slate-500">{t('care.critical.withdrawHint')}</span>
            </label>
            <Button size="sm" variant="secondary" onClick={() => setWithdrawing(false)} disabled={busy !== null}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" disabled={busy !== null || withdrawReason.trim().length < 10} onClick={() => void withdraw()}>
              {busy === 'withdraw' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {t('care.critical.withdrawConfirm')}
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => setWithdrawing(true)}>
            {t('care.critical.withdraw')}
          </Button>
        )
      ) : null}

      {plan && followUpOpen(plan) ? (
        <section className="vm-fade-up rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-teal-200">
          <div className="flex flex-wrap items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700 ring-1 ring-teal-200">
              <CalendarClock className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-display text-base font-semibold text-navy-900">{t('care.followUp.title')}</p>
              <p className="mt-0.5 text-sm text-slate-700">
                {t('care.followUp.due', { date: fmtDate(plan.due_date, locale), weeks: plan.weeks })}
                <span
                  className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${
                    daysUntil(plan.due_date) <= 0 ? 'bg-amber-100 text-amber-800' : 'bg-teal-50 text-teal-800'
                  }`}
                >
                  {dueLabel(daysUntil(plan.due_date), t)}
                </span>
              </p>
              {plan.reason ? <p className="mt-1 text-xs text-slate-500">{plan.reason}</p> : null}
            </div>
            {canAct && !dismissing ? (
              <div className="flex flex-wrap gap-2">
                {role === 'vet' ? (
                  <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} onClick={() =>
                      nav(followUpStudyPath(c.patientId), {
                        state: { followUpOf: c.no, followUpReason: plan.reason ?? undefined } satisfies FollowUpPrefill,
                      })
                    }>
                    {t('care.followUp.send')}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<CalendarPlus className="h-4 w-4" />}
                  onClick={() => addToCalendar(plan.due_date)}
                >
                  {t('care.followUp.calendar')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setDismissing(true)}>
                  {t('care.followUp.dismiss')}
                </Button>
              </div>
            ) : null}
          </div>
          {dismissing ? (
            <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
              <label className="min-w-[14rem] flex-1 text-xs font-medium text-slate-600">
                {t('care.followUp.dismissReason')}
                <input
                  autoFocus
                  maxLength={300}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 block w-full rounded-lg border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
                />
              </label>
              <Button size="sm" variant="secondary" onClick={() => setDismissing(false)} disabled={busy !== null}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" disabled={busy !== null} onClick={() => void dismiss()}>
                {busy === 'dismiss' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                {t('care.followUp.dismissConfirm')}
              </Button>
            </div>
          ) : null}
        </section>
      ) : plan?.dismissed_at ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          {t('care.followUp.closedNote', { when: fmtDateTimeLocal(plan.dismissed_at, locale) })}
          {canAct ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void reopen()}
              className="font-semibold text-teal-700 hover:underline disabled:opacity-60"
            >
              {t('care.followUp.reopen')}
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}
