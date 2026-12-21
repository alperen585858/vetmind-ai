import { displayFindingDescription } from '../../shared/lib/displayClean'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { BackendFinding, BackendReadingTrace } from '../../shared/types'
import { findingFrame, findingText, frameTotals, sliceGroups, sliceName } from './lib/readingTrace'

/** Which slices the model was shown, group by group, and on which slice it read each finding. */
export function ReadingTraceDetails({ trace, output }: { trace: BackendReadingTrace; output: BackendFinding[] }) {
  const { t } = useLocale()
  const unknownSeries = t('modelRuns.reading.noSeries')
  return (
    <details className="mt-1.5 text-xs text-slate-600" data-reading-trace>
      <summary className="cursor-pointer text-[11px] text-slate-500 hover:text-navy-900">
        {t('modelRuns.reading.title', frameTotals(trace.batches))}
      </summary>
      <p className="mt-1 text-[11px] text-slate-500">{t('modelRuns.reading.intro')}</p>
      <ol className="mt-1.5 space-y-2">
        {trace.batches.map((batch) => (
          <li key={batch.number} className="rounded-lg bg-slate-50 px-2.5 py-2" data-batch-outcome={batch.outcome}>
            <p className="font-semibold text-navy-900">
              {t('modelRuns.reading.group', { n: batch.number })} · {t(`modelRuns.reading.batch.${batch.outcome}`)}
            </p>
            <p className="text-[11px] text-slate-500">
              {[
                batch.chat_model,
                batch.asked > 1 ? t('modelRuns.reading.asked', { n: batch.asked }) : null,
                batch.outcome === 'read' && batch.asked === 0 ? t('modelRuns.reading.stored') : null,
                batch.error ? t(`modelRuns.reading.error.${batch.error}`) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <ul className="mt-1 space-y-0.5">
              {sliceGroups(batch).map((group) => (
                <li key={group.key} className="break-words">
                  {t(`modelRuns.reading.frame.${group.outcome}`)}: {group.series ?? unknownSeries}{' '}
                  <span className="tabular-nums">{group.slices.join(', ')}</span>
                </li>
              ))}
            </ul>
            {batch.findings.length ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {batch.findings.map((finding, i) => {
                  const frame = findingFrame(batch, finding)
                  return (
                    <li key={i}>
                      {displayFindingDescription(findingText(finding, output))}{' '}
                      <span className={frame ? 'text-slate-500' : 'text-amber-800'}>
                        (
                        {frame
                          ? t('modelRuns.reading.slice', { series: frame.series_label ?? unknownSeries, n: sliceName(frame) })
                          : t(`modelRuns.reading.link.${finding.slice_link === 'unknown_image' ? 'unknown_image' : 'unnamed'}`)}
                        {finding.from_checklist ? ` · ${t('modelRuns.reading.checklist')}` : ''})
                      </span>
                    </li>
                  )
                })}
              </ul>
            ) : batch.outcome === 'read' ? (
              <p className="mt-1 text-slate-500">{t('modelRuns.reading.noFinding')}</p>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  )
}
