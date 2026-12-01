import { useState } from 'react'
import { GraduationCap } from 'lucide-react'
import { setReportTrainingOptIn } from '../../shared/api/reports'
import { useLocale } from '../../shared/shell/LocaleContext'

/** Radiologist-only switch: use this approved report as training data. Off unless turned on. */
export function TrainingOptInCard({
  caseId,
  optIn,
  onChanged,
  onError,
}: {
  caseId: string
  optIn: boolean
  onChanged: (optIn: boolean) => void | Promise<void>
  onError: (message: string) => void
}) {
  const { t } = useLocale()
  const [busy, setBusy] = useState(false)

  const toggle = async () => {
    setBusy(true)
    try {
      const saved = await setReportTrainingOptIn(caseId, !optIn)
      await onChanged(Boolean(saved.training_opt_in))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mx-8 mb-6 flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-soft print:hidden">
      <span className={`mt-0.5 rounded-xl p-2 ${optIn ? 'bg-teal-50 text-teal-700' : 'bg-slate-100 text-slate-500'}`}>
        <GraduationCap className="h-4 w-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-navy-900">{t('reports.training.title')}</p>
        <p className="mt-0.5 text-xs text-slate-500">{optIn ? t('reports.training.on') : t('reports.training.off')}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={optIn}
        aria-label={t('reports.training.title')}
        disabled={busy}
        onClick={() => void toggle()}
        className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
          optIn ? 'bg-[#0D827B]' : 'bg-slate-300'
        }`}
      >
        <span
          className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            optIn ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </section>
  )
}
