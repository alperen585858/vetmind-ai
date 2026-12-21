import { AlertTriangle, Scale } from 'lucide-react'
import { Card, CardHeader } from '../../shared/ui/Card'
import { EmptyState } from '../../shared/ui/EmptyState'
import { useLocale } from '../../shared/shell/LocaleContext'
import { ErrorSourcesTable } from './ErrorSourcesTable'
import { REFERENCE_ERROR_CATEGORIES, type ReferenceEvalResult } from '../../shared/api'

function num(v: number | null | undefined, digits = 2) {
  return v == null ? '—' : v.toFixed(digits)
}

function pct(v: number | null | undefined) {
  return v == null ? '—' : `%${Math.round(v * 100)}`
}

/** Expert reference-report evaluation (GREEN-style, #130). */
export function ReferenceEvalCard({ result }: { result: ReferenceEvalResult | null }) {
  const { t } = useLocale()
  const runs = result?.runs ?? []

  if (!result || !runs.length) {
    return (
      <Card className="mb-8">
        <EmptyState icon={<Scale className="h-6 w-6" />} title={t('admin.refEvalEmpty')} text={t('admin.refEvalEmptyText')} />
      </Card>
    )
  }

  const agreements = runs.filter((r) => r.summary.judge_agreement)
  const noisy = runs.find((r) => r.summary.judge_noise)?.summary.judge_noise
  const splits = (result.stability ?? []).filter((s) => s.judge_sd != null)
  const tuning = Math.max(0, ...runs.map((r) => r.summary.n_tuning ?? 0))

  return (
    <Card className="mb-8">
      <CardHeader
        title={t('admin.refEvalTitle')}
        subtitle={`${result.set} · ${result.n_cases} ${t('admin.clsEvalCases').toLowerCase()} · ${result.file}`}
        icon={<Scale className="h-5 w-5" />}
      />
      {result.synthetic && (
        <p className="mx-5 mb-3 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {t('admin.refEvalSynthetic')}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-5 py-2">{t('admin.metricCol')}</th>
              {runs.map((r) => (
                <th key={`${r.label}-${r.judge_model}`} className="px-3 py-2 font-mono">{r.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <tr>
              <td className="px-5 py-2 text-slate-600">{t('admin.refEvalJudge')}</td>
              {runs.map((r, i) => <td key={i} className="px-3 py-2 font-mono text-xs">{r.judge_model}</td>)}
            </tr>
            <tr>
              <td className="px-5 py-2 text-slate-600">{t('admin.refEvalScored')}</td>
              {runs.map((r, i) => <td key={i} className="px-3 py-2">{r.summary.n_ok}/{r.summary.n_cases}</td>)}
            </tr>
            <tr className="font-semibold">
              <td className="px-5 py-2 text-slate-600">{t('admin.refEvalGreen')}</td>
              {runs.map((r, i) => (
                <td key={i} className="px-3 py-2 text-navy-900">
                  {num(r.summary.green)}
                  {r.summary.green_std != null && <span className="font-normal text-slate-500"> ± {num(r.summary.green_std)}</span>}
                </td>
              ))}
            </tr>
            {tuning > 0 && (
              <tr className="font-semibold">
                <td className="px-5 py-2 text-slate-600">{t('admin.refEvalGreenHeldOut', { n: tuning })}</td>
                {runs.map((r, i) => (
                  <td key={i} className="px-3 py-2 text-navy-900">
                    {num(r.summary.green_held_out)}
                    {r.summary.green_held_out_std != null && (
                      <span className="font-normal text-slate-500"> ± {num(r.summary.green_held_out_std)}</span>
                    )}
                  </td>
                ))}
              </tr>
            )}
            <tr>
              <td className="px-5 py-2 text-slate-600">{t('admin.refEvalSigCases')}</td>
              {runs.map((r, i) => <td key={i} className="px-3 py-2">{pct(r.summary.cases_with_significant_error)}</td>)}
            </tr>
            {noisy && (
              <tr>
                <td className="px-5 py-2 text-slate-600">{t('admin.refEvalJudgeNoise', { k: noisy.judge_repeats })}</td>
                {runs.map((r, i) => {
                  const n = r.summary.judge_noise
                  return (
                    <td key={i} className="px-3 py-2">
                      {n ? t('admin.refEvalJudgeNoiseValue', { sd: num(n.green_sd), flip: pct(n.verdict_flip_rate) }) : '—'}
                    </td>
                  )
                })}
              </tr>
            )}
            {REFERENCE_ERROR_CATEGORIES.map((cat) => (
              <tr key={cat}>
                <td className="px-5 py-2 text-slate-600">{t(`admin.refEvalCategory.${cat}`)}</td>
                {runs.map((r, i) => (
                  <td key={i} className="px-3 py-2">
                    {num(r.summary.significant_per_case[cat])}
                    <span className="text-slate-400"> · {num(r.summary.minor_per_case[cat])}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {runs.map((r, i) => <ErrorSourcesTable key={`src-${i}`} run={r} />)}
      {splits.length > 0 && (
        <div className="border-t border-slate-100 px-5 py-3 text-xs text-slate-600">
          {splits.map((s) => (
            <p key={s.group} className="font-mono">
              {t('admin.refEvalSplit', {
                group: s.group,
                n: s.n_runs,
                total: num(s.case_sd),
                judge: num(s.judge_sd),
                writer: num(s.writer_sd),
              })}
            </p>
          ))}
          <p className="mt-1 text-slate-500">{t('admin.refEvalSplitHint')}</p>
        </div>
      )}
      {agreements.map((r) => {
        const a = r.summary.judge_agreement!
        return (
          <div key={`agr-${r.label}-${r.judge_model}`} className="border-t border-slate-100 px-5 py-4">
            <h3 className="mb-1 text-sm font-semibold text-navy-900">
              {t('admin.refEvalAgreement', { judge: r.judge_model, n: a.n })}
            </h3>
            <p className="mb-2 text-xs text-slate-600">
              {t('admin.refEvalAgreementLine', {
                mae: num(a.green_mae),
                r: num(a.green_pearson),
              })}
            </p>
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1">{t('admin.refEvalErrorType')}</th>
                  <th className="py-1">{t('admin.refEvalAgree')}</th>
                  <th className="py-1">Kappa</th>
                </tr>
              </thead>
              <tbody>
                {REFERENCE_ERROR_CATEGORIES.map((cat) => (
                  <tr key={cat}>
                    <td className="py-0.5 text-slate-600">{t(`admin.refEvalCategory.${cat}`)}</td>
                    <td className="py-0.5">{pct(a.categories[cat].agreement)}</td>
                    <td className="py-0.5">{num(a.categories[cat].kappa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
      <p className="border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400">{t('admin.refEvalFooter')}</p>
    </Card>
  )
}
