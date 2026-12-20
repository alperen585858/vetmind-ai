import { Loader2 } from 'lucide-react'
import { useReportVersionDiff } from '../../shared/hooks/useReportVersionDiff'
import { useLocale } from '../../shared/shell/LocaleContext'
import { sectionDiff, sectionLabelsFromT } from '../../shared/ui/ReportVersionCompare'
import type { BackendReportVersionSummary } from '../../shared/types'

/** The version before ``shown`` among those the reader may open ([1, 3, 5]: 3 for 5); none for the first. */
export function previousVersion(versions: readonly { version: number }[], shown: number): number | null {
  const earlier = versions.map((v) => v.version).filter((v) => v < shown)
  return earlier.length ? Math.max(...earlier) : null
}

/** What the version on screen changed from the one before it: only changed sections, no dropdowns. */
export function ReportRevisionSimple({
  caseId,
  versions,
  shownVersion,
}: {
  caseId: string
  versions: BackendReportVersionSummary[]
  /** The version whose text the page shows now, not one that is still loading. */
  shownVersion: number
}) {
  const { t } = useLocale()
  const previous = previousVersion(versions, shownVersion)
  const { result, error, loading, retry } = useReportVersionDiff(
    previous == null ? null : { caseId, left: previous, right: shownVersion },
  )
  if (previous == null) return null
  const changed = result
    ? sectionDiff(result.left, result.right, sectionLabelsFromT(t)).filter((row) => row.changed)
    : []

  return (
    <div className="rounded-xl border border-violet-200 bg-white shadow-soft" data-testid="what-changed">
      <div className="border-b border-violet-100 px-5 py-3">
        <p className="text-sm font-semibold text-navy-900">{t('versionCompare.whatChanged')}</p>
        <p className="text-xs text-slate-500">
          v{previous} → v{shownVersion} · {t('versionCompare.changedOnly')}
        </p>
      </div>
      <div className="px-5 py-4">
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> {t('versionCompare.loadingShort')}
          </p>
        ) : error ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
            {t('versionCompare.loadFailed')}
            <button type="button" className="font-semibold underline" onClick={retry}>
              {t('common.retry')}
            </button>
          </p>
        ) : changed.length === 0 ? (
          <p className="text-sm text-slate-500">{t('versionCompare.unchanged')}</p>
        ) : (
          <ul className="space-y-4">
            {changed.map((r) => (
              <li key={r.label}>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-violet-800">{r.label}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="mb-1 text-[11px] font-medium text-slate-500">{t('versionCompare.left')}</p>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{r.left || '—'}</p>
                  </div>
                  <div className="rounded-lg bg-violet-50 p-3">
                    <p className="mb-1 text-[11px] font-medium text-violet-700">{t('versionCompare.revised')}</p>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-navy-900">{r.right || '—'}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
