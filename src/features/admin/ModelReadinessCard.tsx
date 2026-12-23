import { BrainCircuit } from 'lucide-react'
import type { TranslateFn } from '../../i18n'
import type { BackendModelReadiness } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../shared/ui/Card'

const STATES = new Map([
  ['available', { key: 'stateAvailable', tone: 'text-emerald-700' }],
  ['configured', { key: 'stateConfigured', tone: 'text-emerald-700' }],
  ['synthetic', { key: 'stateSynthetic', tone: 'text-slate-600' }],
  ['not_configured', { key: 'stateNotConfigured', tone: 'text-amber-800' }],
])
const SOURCES = new Map([
  ['mock', 'sourceMock'],
  ['synthetic', 'sourceSynthetic'],
  ['real', 'sourceReal'],
])

/** A code this screen has no word for is shown as it came, never as "ready". */
function sourceLabel(source: string, t: TranslateFn) {
  const key = SOURCES.get(source)
  return key ? t(`admin.modelCard.${key}`) : source
}

/** What a model lacks, in words; a code without words stays visible. */
function lackLabel(code: string, t: TranslateFn) {
  const key = `admin.modelCard.lacks.${code}`
  const text = t(key)
  return text === key ? code : text
}

const list = (values: string[]) => values.join(', ') || '—'

/** Admin: which AI models are registered, whether each can run and what it still lacks. */
export function ModelReadinessCard({
  readiness,
  error,
  loading,
}: {
  readiness: BackendModelReadiness | null
  error: string | null
  loading: boolean
}) {
  const { t } = useLocale()
  const steps = readiness?.remaining_steps_to_first_real_model ?? []
  return (
    <Card className="mb-6">
      <CardHeader title={t('admin.modelCard.title')} subtitle={t('admin.modelCard.sub')} icon={<BrainCircuit className="h-5 w-5" />} />
      {loading && !readiness && !error && <p className="px-5 pb-5 text-sm text-slate-500">{t('admin.sysModelsQuerying')}</p>}
      {error && <p className="px-5 pb-5 text-sm text-amber-800">{error}</p>}
      {readiness && (
        <>
          <p className="px-5 pb-3 text-xs text-slate-500">
            {t('admin.modelCard.counts', {
              enabled: String(readiness.enabled_count),
              total: String(readiness.model_count),
              missing: String(readiness.models_with_blockers ?? 0),
            })}{' '}
            {t(readiness.pixel_analysis_default ? 'admin.modelCard.pixelsOn' : 'admin.modelCard.pixelsOff')}{' '}
            {t('admin.modelCard.notValidated')}
          </p>
          <div className="overflow-x-auto px-2 pb-4">
            <table className="min-w-full divide-y divide-slate-100">
              <thead className="bg-slate-50/70">
                <tr>
                  {['model', 'state', 'scope', 'tasks', 'kind'].map((col) => (
                    <th key={col} className="th">{t(`admin.modelCard.${col}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readiness.models.map((m) => {
                  const state = STATES.get(m.availability)
                  const lacks = (m.blockers ?? []).map((code) => lackLabel(code, t))
                  return (
                    <tr key={m.model_id}>
                      <td className="td">
                        <p className="font-mono text-xs font-medium text-navy-900">{m.model_id}</p>
                        <p className="text-[11px] text-slate-500">
                          v{m.version} · {sourceLabel(m.source_kind, t)}
                          {m.enabled ? '' : ` · ${t('admin.modelCard.disabled')}`}
                        </p>
                        {lacks.length > 0 && (
                          <p className="mt-0.5 max-w-[12rem] whitespace-normal text-[11px] text-amber-900">
                            {t('admin.modelCard.missing', { list: lacks.join(', ') })}
                          </p>
                        )}
                      </td>
                      <td className="td">
                        <span className={state?.tone ?? 'text-amber-800'}>
                          {state ? t(`admin.modelCard.${state.key}`) : m.availability}
                        </span>
                      </td>
                      <td className="td text-xs text-slate-600">{`${list(m.modalities)} / ${list(m.body_regions)}`}</td>
                      <td className="td text-xs text-slate-600">
                        {list(m.task_capabilities)}
                        <span className="mt-0.5 block text-[11px] text-slate-500">
                          {t('admin.modelCard.input', { list: list(m.input_requirements) })} ·{' '}
                          {t(m.allows_pixel_analysis ? 'admin.modelCard.pixelsAllowed' : 'admin.modelCard.pixelsDenied')}
                        </span>
                      </td>
                      <td className="td font-mono text-xs">{m.adapter_kind}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {steps.length > 0 && (
            <div className="border-t border-slate-100 px-5 py-3">
              <p className="text-xs font-semibold text-navy-900">{t('admin.sysNextSteps')}</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-[11px] text-slate-600">
                {steps.slice(0, 6).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </div>
          )}
        </>
      )}
    </Card>
  )
}
