import { BrainCircuit } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { localizePath } from '../../i18n/paths'
import { fetchModelReadiness, fetchModelReviewSummary } from '../../shared/api'
import type { BackendModelReadiness } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { ModelReviewSummary } from '../../shared/types'
import { Card, CardHeader } from '../../shared/ui/Card'
import { PageHeader } from '../../shared/ui/PageHeader'
import { modelInventory, type InventoryRow } from './lib/modelInventory'

const KIND_STYLE: Record<InventoryRow['kind'], string> = {
  real: 'bg-emerald-100 text-emerald-800',
  mock: 'bg-amber-100 text-amber-900',
  other: 'bg-slate-200 text-slate-600',
}

/** The models registered on this server: real or mock, on or off, and what was recorded for each. */
export default function Modules() {
  const { t, locale } = useLocale()
  const [readiness, setReadiness] = useState<BackendModelReadiness | null>(null)
  const [summary, setSummary] = useState<ModelReviewSummary | null>(null)
  const [failed, setFailed] = useState(false)
  const [countsFailed, setCountsFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    const ac = new AbortController()
    setFailed(false)
    setCountsFailed(false)
    fetchModelReadiness()
      .then((d) => !ac.signal.aborted && setReadiness(d))
      .catch(() => {
        if (ac.signal.aborted) return
        setReadiness(null) // an earlier list is not shown as if it were current
        setFailed(true)
      })
    fetchModelReviewSummary(ac.signal)
      .then((d) => !ac.signal.aborted && setSummary(d))
      .catch(() => !ac.signal.aborted && setCountsFailed(true))
    return () => ac.abort()
  }, [attempt])

  const inv = readiness ? modelInventory(readiness, summary) : null
  const num = (v: number | null) => (v === null ? t('common.dash') : String(v))
  return (
    <>
      <PageHeader title={t('admin.modulesTitle')} subtitle={t('admin.modulesSubtitle')} />
      <Card>
        <CardHeader
          title={t('admin.invTitle')}
          subtitle={inv ? t('admin.invSummary', { total: inv.total, real: inv.real, enabled: inv.enabled }) : undefined}
          icon={<BrainCircuit className="h-5 w-5" />}
        />
        <div className="space-y-3 px-5 pb-5">
          {failed && (
            <p role="alert" className="text-sm text-rose-800">
              {t('admin.invLoadFail')}{' '}
              <button type="button" className="font-semibold underline" onClick={retry}>
                {t('common.retry')}
              </button>
            </p>
          )}
          {countsFailed && inv && (
            <p role="status" className="text-sm text-amber-800">
              {t('admin.invCountsFail')}{' '}
              <button type="button" className="font-semibold underline" onClick={retry}>
                {t('common.retry')}
              </button>
            </p>
          )}
          {inv && !inv.rows.length && <p className="text-sm text-slate-500">{t('admin.invEmpty')}</p>}
          {inv && inv.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={t('admin.invTitle')}>
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2">{t('admin.invColModel')}</th>
                    <th className="px-3 py-2">{t('admin.invColKind')}</th>
                    <th className="px-3 py-2">{t('admin.invColScope')}</th>
                    <th className="px-3 py-2 text-right">{t('admin.invColRuns')}</th>
                    <th className="px-3 py-2 text-right">{t('admin.invColConflicts')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inv.rows.map((r) => (
                    <tr key={`${r.modelId}@${r.version}`} className={r.enabled ? '' : 'opacity-60'}>
                      <td className="px-3 py-2">
                        <p className="font-mono text-xs font-medium text-navy-900">{r.modelId}</p>
                        <p className="text-[11px] text-slate-500">
                          v{r.version} · {r.enabled ? t('admin.invOn') : t('admin.invOff')}
                          {r.blockers.length > 0 && ` · ${r.blockers.join(', ')}`}
                        </p>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${KIND_STYLE[r.kind]}`}>
                          {t(`admin.invKind.${r.kind}`)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-600">
                        {(r.modalities.join(', ') || t('common.dash')) + ' / ' + (r.regions.join(', ') || t('common.dash'))}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <p className="font-semibold text-navy-900">{num(r.runs)}</p>
                        {!!r.runs && (
                          <p className="text-[11px] text-slate-500">
                            {t('admin.invRunsDetail', { answered: num(r.answered), failed: num(r.failed) })}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right text-xs text-slate-600">
                        {r.conflictsHeld === null
                          ? t('common.dash')
                          : t('admin.invConflicts', { held: r.conflictsHeld, notHeld: num(r.conflictsNotHeld) })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-slate-500">
            {t('admin.invNote')}{' '}
            <Link className="font-semibold text-teal-700 underline" to={localizePath('/model-performansi', locale)}>
              {t('admin.invPerfLink')}
            </Link>
          </p>
        </div>
      </Card>
    </>
  )
}
