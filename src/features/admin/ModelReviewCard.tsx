import { useEffect, useState } from 'react'
import { conflictCallsText } from './lib/conflictCalls'
import { selfCheckText } from './lib/selfCheck'
import { UsersRound } from 'lucide-react'
import { fetchModelReviewSummary } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { ModelReviewSummary } from '../../shared/types'
import { Card, CardHeader } from '../../shared/ui/Card'
import { durationText } from '../../shared/lib/durationText'
import { ModelErrorAreas } from './ModelErrorAreas'

const VERDICT_COLS = ['correct', 'partially_correct', 'incorrect', 'not_assessable', 'disputed', 'undecided'] as const

/** Counts from radiologist decisions per model. Not a ranking: rates appear only with enough real data. */
export function ModelReviewCard() {
  const { t } = useLocale()
  const [data, setData] = useState<ModelReviewSummary | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    fetchModelReviewSummary(ac.signal)
      .then((d) => !ac.signal.aborted && setData(d))
      .catch(() => !ac.signal.aborted && setFailed(true))
    return () => ac.abort()
  }, [])
  const pct = (v: number) => `%${Math.round(v * 100)}`
  return (
    <Card className="mb-8">
      <CardHeader title={t('modelReview.title')} subtitle={t('modelReview.subtitle')} icon={<UsersRound className="h-5 w-5" />} />
      <div className="space-y-4 px-5 pb-5">
        {failed ? (
          <p role="alert" className="text-sm text-rose-800">
            {t('modelReview.failed')}
          </p>
        ) : !data ? null : !data.models.length ? (
          <p className="text-sm text-slate-500">{t('modelReview.empty')}</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={t('modelReview.title')}>
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t('modelReview.model')}</th>
                    <th className="px-2 py-2">{t('modelReview.cases')}</th>
                    {VERDICT_COLS.map((v) => (
                      <th key={v} className="px-2 py-2">
                        {t(`modelReview.col.${v}`)}
                      </th>
                    ))}
                    <th className="px-2 py-2">{t('modelReview.missed')}</th>
                    <th className="px-2 py-2">{t('modelReview.conflicts')}</th>
                    <th className="px-2 py-2">{t('modelReview.selfCheck')}</th>
                    <th className="px-2 py-2">{t('modelReview.duration')}</th>
                    <th className="px-2 py-2">{t('modelReview.share')}</th>
                    <th className="px-2 py-2">{t('modelReview.runs')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.models.map((m) => (
                    <tr key={`${m.model_id}|${m.model_version}|${m.source}`} data-source={m.source}>
                      <td className="px-2 py-2">
                        <span className="whitespace-nowrap font-mono text-xs">{m.model_id}</span>{' '}
                        <span className="text-[11px] text-slate-500">{m.model_version}</span>
                        <span
                          className={`mt-1 block w-fit whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${m.source === 'real' ? 'bg-sky-50 text-sky-800 ring-sky-200' : 'bg-amber-50 text-amber-800 ring-amber-200'}`}
                        >
                          {t(`modelRuns.source.${m.source}`)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 tabular-nums">
                        {m.reviewed_cases} ({t('modelReview.fully', { n: m.fully_reviewed_cases })})
                      </td>
                      {VERDICT_COLS.map((v) => (
                        <td key={v} className="px-2 py-2 tabular-nums">
                          {m.verdicts[v] ?? 0}
                        </td>
                      ))}
                      <td className="px-2 py-2 tabular-nums">{m.missed_records}</td>
                      {(() => {
                        const calls = conflictCallsText(m.conflicts, t)
                        return (
                          <td className="whitespace-nowrap px-2 py-2 tabular-nums" title={calls.full}>
                            {calls.short}
                          </td>
                        )
                      })()}
                      {(() => {
                        const check = selfCheckText(m.self_check, t)
                        return (
                          <td className="whitespace-nowrap px-2 py-2 tabular-nums" title={check.full} data-cell="self-check">
                            {check.short}
                          </td>
                        )
                      })()}
                      <td className="px-2 py-2 tabular-nums">{durationText(m.median_duration_ms) ?? '—'}</td>
                      <td className="whitespace-nowrap px-2 py-2 tabular-nums">
                        {m.correct_share == null || !m.correct_share_ci95 ? (
                          <span className="text-[11px] text-slate-500">
                            {m.source === 'real' ? t('modelReview.notEnough') : m.source === 'mock' ? t('modelReview.notReal') : t('modelReview.notVerified')}
                          </span>
                        ) : (
                          `${pct(m.correct_share)} (${pct(m.correct_share_ci95[0])}–${pct(m.correct_share_ci95[1])})`
                        )}
                      </td>
                      <td className="min-w-36 px-2 py-2 text-[11px] text-slate-600">
                        {Object.entries(m.outcomes)
                          .map(([k, n]) => `${t(`modelRuns.outcome.${k}`)}: ${n}`)
                          .join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ModelErrorAreas data={data} />
            {data.pairs.length ? (
              <section>
                <h3 className="mb-1 text-sm font-semibold text-navy-900">{t('modelReview.pairs')}</h3>
                <ul className="space-y-1 text-xs text-slate-600">
                  {data.pairs.map((p) => (
                    <li key={`${p.a.model_id}|${p.a.model_version}|${p.b.model_id}|${p.b.model_version}|${p.source}`}>
                      {t('modelReview.sharedCases', { n: p.shared_cases })}:{' '}
                      {[p.a, p.b]
                        .map((s) =>
                          t('modelReview.pairSide', {
                            model: s.model_id,
                            ok: s.verdicts.correct ?? 0,
                            part: s.verdicts.partially_correct ?? 0,
                            bad: s.verdicts.incorrect ?? 0,
                            missed: s.missed_records,
                          }),
                        )
                        .join('  |  ')}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
        <p className="text-[11px] text-slate-500">
          {t('modelReview.note', { n: data?.min_decided_for_rate ?? 30, c: data?.min_cases_for_rate ?? 10 })}
        </p>
      </div>
    </Card>
  )
}
