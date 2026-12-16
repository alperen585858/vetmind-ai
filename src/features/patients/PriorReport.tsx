import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { getReportVersion } from '../../shared/api'
import { getSectionLabels } from '../../shared/demo/clinic'
import { stripCitations } from '../../shared/lib/patientLib'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { BackendDraftReport } from '../../shared/types'

/** The approved report of an earlier study, read-only and in place: the report being written stays open. */
export function PriorReport({ caseId, version }: { caseId: string; version: number }) {
  const { t } = useLocale()
  const [report, setReport] = useState<BackendDraftReport | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    setReport(null)
    setFailed(false)
    getReportVersion(caseId, version, ctrl.signal)
      .then((v) => {
        if (!ctrl.signal.aborted) setReport(v.content)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true)
      })
    return () => ctrl.abort()
  }, [caseId, version])

  if (failed) return <p role="alert" className="text-sm text-rose-700">{t('patients.priorReportFailed')}</p>
  if (!report) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-500" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('patients.priorReportLoading')}
      </p>
    )
  }
  const labels = getSectionLabels(t)
  const sections = [
    { label: labels.degerlendirme, text: report.impression.text },
    { label: labels.bulgular, text: report.findings.text },
    { label: labels.oneriler, text: report.recommendations.text },
  ].filter((s) => s.text.trim())
  return (
    <div className="space-y-3 rounded-lg bg-slate-50 px-4 py-3">
      <p className="text-xs text-slate-500">{t('patients.priorReportVersion', { version })}</p>
      {sections.map(({ label, text }) => (
        <section key={label}>
          <h4 className="text-xs font-semibold text-slate-600">{label}</h4>
          <p className="mt-0.5 whitespace-pre-line text-sm text-slate-800">{stripCitations(text)}</p>
        </section>
      ))}
    </div>
  )
}
