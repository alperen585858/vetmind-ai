import { useEffect, useState } from 'react'
import { MessageSquareWarning } from 'lucide-react'
import { Card, CardHeader } from '../../shared/ui/Card'
import { useLocale } from '../../shared/shell/LocaleContext'
import { useApp } from '../../shared/shell/AppContext'
import { fetchWarningFeedback, setWarningCheckMinor, type WarningCheckFeedback } from '../../shared/api/admin'
import { forgetMinorChecks } from '../../shared/hooks/useMinorChecks'
import { SERIOUS_CHECKS } from '../../shared/lib/grounding'

// Suggest demoting a check once enough marks say it is mostly wrong.
const SUGGEST_MIN_JUDGED = 5
const SUGGEST_WRONG_RATE = 0.5

/** How often each validation check was marked wrong by radiologists (GET /llm/warning-feedback).
 *  A serious check that misfires too often can be demoted to a minor warning (nothing is hidden). */
export function WarningFeedbackCard() {
  const { t } = useLocale()
  const { pushToast } = useApp()
  const [checks, setChecks] = useState<WarningCheckFeedback[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    fetchWarningFeedback(ac.signal)
      .then((d) => !ac.signal.aborted && setChecks(d.checks))
      .catch(() => !ac.signal.aborted && setFailed(true))
    return () => ac.abort()
  }, [])

  const toggle = (c: WarningCheckFeedback) => {
    setBusy(c.check)
    setWarningCheckMinor(c.check, !c.minor)
      .then((r) => {
        forgetMinorChecks()
        const minor = new Set(r.minor)
        setChecks((cur) => cur?.map((x) => ({ ...x, minor: minor.has(x.check) })) ?? cur)
      })
      .catch(() => pushToast({ tone: 'warning', title: t('warningFeedback.toggleFailed') }))
      .finally(() => setBusy(null))
  }

  const rows = (checks ?? []).filter((c) => c.wrong + c.useful > 0 || c.minor)
  return (
    <Card className="mb-8">
      <CardHeader
        title={t('warningFeedback.title')}
        subtitle={t('warningFeedback.subtitle')}
        icon={<MessageSquareWarning className="h-5 w-5" />}
      />
      <div className="px-5 pb-5">
        {failed ? (
          <p role="alert" className="text-sm text-rose-800">{t('warningFeedback.failed')}</p>
        ) : !checks ? null : !rows.length ? (
          <p className="text-sm text-slate-500">{t('warningFeedback.empty')}</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={t('warningFeedback.title')}>
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t('warningFeedback.check')}</th>
                    <th className="px-2 py-2 text-right">{t('warningFeedback.shown')}</th>
                    <th className="px-2 py-2 text-right">{t('warningFeedback.useful')}</th>
                    <th className="px-2 py-2 text-right">{t('warningFeedback.wrong')}</th>
                    <th className="px-2 py-2 text-right">{t('warningFeedback.wrongRate')}</th>
                    <th className="px-2 py-2 text-right">{t('warningFeedback.level')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((c) => {
                    const judged = c.wrong + c.useful
                    const suggest =
                      !c.minor && judged >= SUGGEST_MIN_JUDGED && (c.wrong_rate ?? 0) >= SUGGEST_WRONG_RATE
                    return (
                      <tr key={c.check}>
                        <td className="px-2 py-2 text-slate-700">{t(`warningFeedback.checks.${c.check}`)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{c.shown}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{c.useful}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{c.wrong}</td>
                        <td
                          className={`px-2 py-2 text-right font-semibold tabular-nums ${
                            (c.wrong_rate ?? 0) >= SUGGEST_WRONG_RATE ? 'text-rose-700' : 'text-slate-700'
                          }`}
                        >
                          {c.wrong_rate == null ? '—' : `%${Math.round(c.wrong_rate * 100)}`}
                        </td>
                        <td className="px-2 py-2 text-right">
                          {SERIOUS_CHECKS.has(c.check) ? (
                            <button
                              type="button"
                              disabled={busy === c.check}
                              onClick={() => toggle(c)}
                              title={suggest ? t('warningFeedback.suggestMinor') : undefined}
                              className={`rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset transition disabled:opacity-50 ${
                                c.minor
                                  ? 'bg-slate-50 text-slate-600 ring-slate-200 hover:bg-slate-100'
                                  : suggest
                                    ? 'bg-rose-50 text-rose-800 ring-rose-200 hover:bg-rose-100'
                                    : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              {c.minor ? t('warningFeedback.makeSerious') : t('warningFeedback.makeMinor')}
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">{t('warningFeedback.alreadyMinor')}</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">{t('warningFeedback.note')}</p>
            <p className="mt-1 text-xs text-slate-500">{t('warningFeedback.levelNote')}</p>
          </>
        )}
      </div>
    </Card>
  )
}
