import { useLocale } from '../../shared/shell/LocaleContext'
import { REFERENCE_ERROR_SOURCES, type ReferenceEvalRun } from '../../shared/api'
import { sourceRows, type SourceCell } from './lib/errorSources'

/** Whether the errors of the reports come from the image reading or from the writing (#459). */
export function ErrorSourcesTable({ run }: { run: ReferenceEvalRun }) {
  const { t } = useLocale()
  const rows = sourceRows(run)
  const summary = run.summary.error_sources
  if (!rows || !summary) return null

  const line = (key: string, name: string, cell: SourceCell, cls = 'text-slate-600') => (
    <tr key={key}>
      <td className={`py-0.5 ${cls}`}>{name}</td>
      {REFERENCE_ERROR_SOURCES.map((source) => (
        <td key={source} className="py-0.5 tabular-nums">
          {cell[source].significant}
          <span className="text-slate-400"> · {cell[source].minor}</span>
        </td>
      ))}
    </tr>
  )
  const head = (first: string) => (
    <tr>
      <th className="py-1">{first}</th>
      {REFERENCE_ERROR_SOURCES.map((source) => (
        <th key={source} className="py-1">{t(`admin.refEvalSource.${source}`)}</th>
      ))}
    </tr>
  )
  return (
    <section className="border-t border-slate-100 px-5 py-4" data-error-sources>
      <h3 className="mb-1 text-sm font-semibold text-navy-900">
        {t('admin.refEvalSource.title', { label: run.label, n: summary.n_cases })}
      </h3>
      <p className="mb-2 text-xs text-slate-600">{t('admin.refEvalSource.intro')}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-slate-500">{head(t('admin.refEvalSource.type'))}</thead>
          <tbody>
            {rows.categories.map((r) => line(r.category, t(`admin.refEvalCategory.${r.category}`), r.cell))}
            {line('total', t('admin.refEvalSource.total'), rows.total, 'font-semibold text-navy-900')}
          </tbody>
          {rows.cases.length ? (
            <>
              <thead className="text-left text-slate-500">{head(t('admin.refEvalSource.case'))}</thead>
              <tbody>{rows.cases.map((r) => line(r.caseId, r.caseId, r.cell))}</tbody>
            </>
          ) : null}
        </table>
      </div>
      {summary.n_unknown > 0 ? (
        <p className="mt-2 text-xs text-slate-500">{t('admin.refEvalSource.unknown', { n: summary.n_unknown })}</p>
      ) : null}
    </section>
  )
}
