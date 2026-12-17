import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, GitCompareArrows } from 'lucide-react'
import { fetchLatestModelRegression } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { ModelRegressionResult } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'
import { regressionState } from './lib/regressionState'

const COLS = ['cases', 'points', 'both_met', 'fixed', 'regressed', 'both_failed'] as const

const TONE = {
  worse: 'bg-rose-50 text-rose-900',
  steady: 'bg-emerald-50 text-emerald-900',
  nothing: 'bg-slate-50 text-slate-700',
} as const

/** Newest old-versus-new model comparison on points radiologists decided (scripts/decision_regression.py). */
export function ModelRegressionCard() {
  const { t } = useLocale()
  // undefined = loading, null = nothing compared yet
  const [data, setData] = useState<ModelRegressionResult | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const load = useCallback((signal?: AbortSignal) => {
    setFailed(false)
    fetchLatestModelRegression(signal)
      .then((d) => !signal?.aborted && setData(d))
      .catch(() => !signal?.aborted && setFailed(true))
  }, [])
  useEffect(() => {
    const ac = new AbortController()
    load(ac.signal)
    return () => ac.abort()
  }, [load])

  const state = data ? regressionState(data) : null
  const lost = data?.coverage.candidate_failed ?? 0
  return (
    <Card className="mb-8">
      <CardHeader
        title={t('modelRegression.title')}
        subtitle={t('modelRegression.subtitle')}
        icon={<GitCompareArrows className="h-5 w-5" />}
      />
      <div className="space-y-4 px-5 pb-5 text-sm">
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-rose-800">
            {t('modelRegression.failed')}
            <Button size="sm" variant="secondary" onClick={() => load()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : data === undefined ? null : !data || !state ? (
          <p className="text-slate-500">{t('modelRegression.empty')}</p>
        ) : (
          <>
            {data.synthetic ? (
              <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0" /> {t('modelRegression.synthetic')}
              </p>
            ) : null}
            <p data-state={state} className={`rounded-lg px-3 py-2 font-semibold ${TONE[state]}`}>
              {t(`modelRegression.state.${state}`)}
              {lost ? <span className="block font-normal">{t('modelRegression.lost', { n: lost })}</span> : null}
            </p>
            <dl className="grid gap-x-4 gap-y-1 text-xs text-slate-600 sm:grid-cols-[auto_1fr]">
              <dt>{t('modelRegression.baseline')}</dt>
              <dd className="break-all font-mono">{data.baseline}</dd>
              <dt>{t('modelRegression.candidate')}</dt>
              <dd className="break-all font-mono">{data.candidate}</dd>
            </dl>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={t('modelRegression.title')}>
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t('modelRegression.split')}</th>
                    {COLS.map((c) => (
                      <th key={c} className="px-2 py-2">
                        {t(`modelRegression.col.${c}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(['dev', 'test'] as const).map((s) => (
                    <tr key={s}>
                      <td className="px-2 py-2">{t(`modelRegression.${s}`)}</td>
                      {COLS.map((c) => (
                        <td key={c} className="px-2 py-2 tabular-nums">
                          {data.splits[s][c]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.needs_code ? <p className="text-xs text-slate-600">{t('modelRegression.needsCode', { n: data.needs_code })}</p> : null}
          </>
        )}
        <p className="text-[11px] text-slate-500">{t('modelRegression.note')}</p>
      </div>
    </Card>
  )
}
