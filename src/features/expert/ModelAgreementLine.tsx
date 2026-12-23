import { useEffect, useState } from 'react'
import { AlertTriangle, Layers } from 'lucide-react'
import { fetchCaseModelRuns } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { BackendCaseModelRuns } from '../../shared/types'
import { agreementOf, overallSource } from './lib/modelRuns'

/** One line over the case: do the models of the latest analysis say the same? Opens the Models tab. */
export function ModelAgreementLine({ caseId, onOpen }: { caseId: string; onOpen: () => void }) {
  const { t } = useLocale()
  const [latest, setLatest] = useState<BackendCaseModelRuns | undefined>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const ac = new AbortController()
    setLatest(undefined)
    setFailed(false)
    fetchCaseModelRuns(caseId, ac.signal)
      .then((list) => !ac.signal.aborted && setLatest(list.find((e) => e.is_latest)))
      .catch(() => !ac.signal.aborted && setFailed(true))
    return () => ac.abort()
  }, [caseId, attempt])

  // Silence would look like "no disagreement".
  if (failed)
    return (
      <p role="alert" className="text-xs text-slate-600">
        {t('modelAgreement.failed')}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setAttempt((n) => n + 1)}>
          {t('modelRuns.retry')}
        </button>
      </p>
    )
  const sum = agreementOf(latest)
  if (!latest || !sum) return null

  const found = sum.conflicts + sum.differs + sum.agree + sum.single
  const parts = [
    t(sum.models > 1 ? 'modelAgreement.compared' : 'modelAgreement.notCompared', { n: sum.models }),
    ...(sum.models > 1 ? (['conflicts', 'differs', 'agree', 'single'] as const) : [])
      .filter((k) => sum[k])
      .map((k) => t(`modelAgreement.${k}`, { n: sum[k] })),
    ...(sum.models > 1 && sum.resolved ? [t('modelAgreement.resolved', { n: sum.resolved })] : []),
    ...(found || !sum.models ? [] : [t('modelAgreement.noFindings')]),
    ...(sum.noAnswer ? [t('modelAgreement.noAnswer', { n: sum.noAnswer })] : []),
    ...(sum.unsupported ? [t('modelAgreement.unsupported', { n: sum.unsupported })] : []),
  ]
  const source = overallSource(latest.runs)
  const Icon = sum.conflicts ? AlertTriangle : Layers
  return (
    <button
      type="button"
      onClick={onOpen}
      title={t('modelAgreement.open')}
      data-model-agreement={sum.conflicts ? 'conflict' : 'none'}
      className={`flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1.5 text-left text-xs ring-1 ring-inset ${
        sum.conflicts ? 'bg-rose-50 text-rose-900 ring-rose-200' : 'bg-slate-50 text-slate-700 ring-slate-200'
      }`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{parts.join(' · ')}</span>
      {source !== 'real' ? <span className="font-semibold">{t(`modelRuns.source.${source}`)}</span> : null}
    </button>
  )
}
