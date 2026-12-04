import { useEffect, useState } from 'react'
import { MessageSquareWarning } from 'lucide-react'
import { Card, CardHeader } from '../../shared/ui/Card'
import { useLocale } from '../../shared/shell/LocaleContext'
import { fetchWarningFeedback, type WarningCheckFeedback } from '../../shared/api/admin'

/** How often each validation check was marked wrong by radiologists (GET /llm/warning-feedback). */
export function WarningFeedbackCard() {
  const { t } = useLocale()
  const [checks, setChecks] = useState<WarningCheckFeedback[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    fetchWarningFeedback(ac.signal)
      .then((d) => !ac.signal.aborted && setChecks(d.checks))
      .catch(() => !ac.signal.aborted && setFailed(true))
    return () => ac.abort()
  }, [])
  const judged = (checks ?? []).filter((c) => c.wrong + c.useful > 0)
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
        ) : !checks ? null : !judged.length ? (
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
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {judged.map((c) => (
                    <tr key={c.check}>
                      <td className="px-2 py-2 text-slate-700">{t(`warningFeedback.checks.${c.check}`)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{c.shown}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{c.useful}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{c.wrong}</td>
                      <td
                        className={`px-2 py-2 text-right font-semibold tabular-nums ${
                          (c.wrong_rate ?? 0) >= 0.5 ? 'text-rose-700' : 'text-slate-700'
                        }`}
                      >
                        {c.wrong_rate == null ? '—' : `%${Math.round(c.wrong_rate * 100)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">{t('warningFeedback.note')}</p>
          </>
        )}
      </div>
    </Card>
  )
}
