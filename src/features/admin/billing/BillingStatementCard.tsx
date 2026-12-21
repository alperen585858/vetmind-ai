import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { FileSpreadsheet, Loader2, Receipt } from 'lucide-react'
import { downloadBillingStatementCsv, getBillingStatement, type BillingStatement } from '../../../shared/api'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { recentMonths } from '../dashboard/MonthlyReportCard'

// Labels of the shared ``priority.*`` keys (display values of the Priority type).
const PRIORITY_LABEL: Record<string, string> = { normal: 'Normal', high: 'Yüksek', urgent: 'Acil', stat: 'STAT' }

/** A month's statement: approved reports × the admin price list. ``clinicId`` (admin) picks
 * the clinic; without it the clinic owner sees their own. No money moves here. */
/** Who can set prices is told to; the clinic owner, who cannot, is told why the total leaves them out. */
export function unpricedKey(canSetPrices: boolean): 'billing.unpriced' | 'billing.unpricedOwner' {
  return canSetPrices ? 'billing.unpriced' : 'billing.unpricedOwner'
}

export function BillingStatementCard({
  clinicId,
  clinicPicker,
  onShowPrices,
}: {
  clinicId?: string
  clinicPicker?: ReactNode
  /** Where prices can be edited (admin billing page); without it the reader cannot set prices. */
  onShowPrices?: () => void
}) {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const months = useMemo(() => recentMonths(new Date()), [])
  const [month, setMonth] = useState(months[0])
  const [statement, setStatement] = useState<BillingStatement | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const monthFmt = useMemo(
    () => new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    [locale],
  )
  const money = (value: number, currency: string) =>
    new Intl.NumberFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { style: 'currency', currency }).format(value)
  const needsClinic = clinicId === ''

  useEffect(() => {
    if (needsClinic) {
      setStatement(null)
      return
    }
    let cancelled = false
    setLoading(true)
    getBillingStatement(month, clinicId || undefined)
      .then((s) => !cancelled && setStatement(s))
      .catch((err) => {
        if (cancelled) return
        setStatement(null)
        pushToast({ tone: 'error', title: t('billing.loadFailed'), body: toastErrorBody(err, t) })
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t and pushToast only report errors
  }, [month, clinicId, needsClinic])

  const download = async () => {
    setBusy(true)
    try {
      const blob = await downloadBillingStatementCsv(month, clinicId || undefined)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `vetmind-hesap-${statement?.clinic_id ?? 'klinik'}-${month}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (err) {
      pushToast({ tone: 'error', title: t('billing.downloadFailed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader title={t('billing.statementTitle')} subtitle={t('billing.statementHint')} icon={<Receipt className="h-5 w-5" />} />
      <div className="flex flex-wrap items-end gap-3 px-5 pb-3">
        {clinicPicker}
        <label className="text-xs text-slate-600">
          {t('billing.month')}
          <select
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="mt-1 block rounded-lg border-0 py-1.5 pl-3 pr-8 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {monthFmt.format(new Date(`${m}-01T00:00:00Z`))}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !statement}
          onClick={() => void download()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-teal-700 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="h-4 w-4" aria-hidden />}
          {t('billing.downloadCsv')}
        </button>
      </div>
      <div className="px-5 pb-5 text-sm">
        {needsClinic ? (
          <p className="text-slate-500">{t('billing.pickClinic')}</p>
        ) : loading ? (
          <p className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('common.loading')}
          </p>
        ) : !statement || statement.lines.length === 0 ? (
          <p className="text-slate-500">{t('billing.empty')}</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100">
                <thead className="bg-slate-50/80">
                  <tr>
                    <th className="th">{t('billing.modality')}</th>
                    <th className="th">{t('billing.priority')}</th>
                    <th className="th text-right">{t('billing.reports')}</th>
                    <th className="th text-right">{t('billing.unitPrice')}</th>
                    <th className="th text-right">{t('billing.amount')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {statement.lines.map((line) => (
                    <tr key={`${line.modality}-${line.priority}`}>
                      <td className="td text-xs">{line.modality}</td>
                      <td className="td text-xs">{t(`priority.${PRIORITY_LABEL[line.priority] ?? 'Normal'}`)}</td>
                      <td className="td text-right text-xs tabular-nums">{line.reports}</td>
                      <td className="td text-right text-xs tabular-nums">{money(line.unit_price, statement.currency)}</td>
                      <td className="td text-right text-xs font-semibold tabular-nums">{money(line.amount, statement.currency)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="td text-xs font-semibold" colSpan={2}>
                      {t('billing.total')}
                    </td>
                    <td className="td text-right text-xs font-semibold tabular-nums">{statement.reports}</td>
                    <td className="td" />
                    <td className="td text-right text-sm font-semibold tabular-nums text-navy-900">
                      {money(statement.total, statement.currency)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {statement.unpriced_reports > 0 ? (
              <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-inset ring-amber-200">
                {t(unpricedKey(Boolean(onShowPrices)), { n: statement.unpriced_reports })}
                {onShowPrices ? (
                  <button type="button" onClick={onShowPrices} className="ml-1.5 font-semibold text-amber-900 underline-offset-2 hover:underline">
                    {t('billing.showPrices')}
                  </button>
                ) : null}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Card>
  )
}
