import { useMemo, useState } from 'react'
import { FileSpreadsheet, Loader2 } from 'lucide-react'
import { downloadMonthlyReportCsv } from '../../../shared/api'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'

/** The last ``count`` calendar months, newest first, as YYYY-MM (UTC, like the server). */
export function recentMonths(now: Date, count = 12): string[] {
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

/** Clinic owner dashboard: download one month of quality figures for practice meetings. */
export function MonthlyReportCard() {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const months = useMemo(() => recentMonths(new Date()), [])
  const [month, setMonth] = useState(months[0])
  const [busy, setBusy] = useState(false)
  const fmt = useMemo(
    () => new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    [locale],
  )

  const download = async () => {
    setBusy(true)
    try {
      const blob = await downloadMonthlyReportCsv(month)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `vetmind-kalite-${month}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (err) {
      pushToast({ tone: 'error', title: t('monthlyReport.failed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700 ring-1 ring-teal-100">
        <FileSpreadsheet className="h-5 w-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-navy-900">{t('monthlyReport.title')}</p>
        <p className="text-xs text-slate-500">{t('monthlyReport.hint')}</p>
      </div>
      <label>
        <span className="sr-only">{t('monthlyReport.month')}</span>
        <select
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="rounded-lg border-0 py-1.5 pl-3 pr-8 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
        >
          {months.map((m) => (
            <option key={m} value={m}>
              {fmt.format(new Date(`${m}-01T00:00:00Z`))}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={() => void download()}
        className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-teal-700 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="h-4 w-4" aria-hidden />}
        {t('monthlyReport.download')}
      </button>
    </section>
  )
}
