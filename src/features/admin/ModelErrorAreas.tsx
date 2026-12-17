import { useLocale } from '../../shared/shell/LocaleContext'
import type { ModelReviewSummary } from '../../shared/types'
import { areaModels, areaRows, rated, reviewModelKey } from './lib/reviewAreas'

/** Where radiologists found each model wrong. Counts only: models may have been judged on other cases. */
export function ModelErrorAreas({ data }: { data: ModelReviewSummary }) {
  const { t } = useLocale()
  const models = areaModels(data)
  if (!models.length) return null
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-navy-900">{t('modelAreas.title')}</h3>
        <p className="text-xs text-slate-500">{t('modelAreas.note')}</p>
      </div>
      {(['region', 'finding'] as const).map((by) => {
        const rows = areaRows(models, by)
        return rows.length ? (
          <div key={by} className="overflow-x-auto">
            <table className="w-full text-sm" aria-label={t(`modelAreas.by.${by}`)}>
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t(`modelAreas.by.${by}`)}</th>
                  {models.map((m) => (
                    <th key={reviewModelKey(m)} className="px-2 py-2">
                      <span className="font-mono">{m.model_id}</span>{' '}
                      <span className="font-normal">
                        {m.model_version} · {t(`modelRuns.source.${m.source}`)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={row.name}>
                    <th scope="row" className="px-2 py-2 text-left font-medium text-navy-900">
                      {t(by === 'region' ? `regionName.${row.name}` : `modelAreas.kind.${row.name}`)}
                    </th>
                    {row.cells.map((cell, i) => (
                      <td key={reviewModelKey(models[i]!)} className="px-2 py-2 tabular-nums">
                        {cell ? (
                          <>
                            <span className={cell.incorrect ? 'font-semibold text-rose-800' : 'text-slate-700'}>
                              {t('modelAreas.wrong', { bad: cell.incorrect, n: rated(cell) })}
                            </span>
                            {cell.partially_correct ? (
                              <span className="block text-[11px] text-slate-500">{t('modelAreas.partly', { n: cell.partially_correct })}</span>
                            ) : null}
                            {cell.missed ? (
                              <span className="block text-[11px] text-slate-500">{t('modelAreas.missed', { n: cell.missed })}</span>
                            ) : null}
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-500">{t('modelAreas.none')}</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null
      })}
    </section>
  )
}
