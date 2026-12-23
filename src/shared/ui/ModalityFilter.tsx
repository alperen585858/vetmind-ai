import type { ReactNode } from 'react'
import { useLocale } from '../shell/LocaleContext'

/** '' means every modality. */
export type ModalityFilterValue = '' | 'MR' | 'CT' | 'XR'
const MODALITIES: ModalityFilterValue[] = ['', 'MR', 'CT', 'XR']

/** The modality choice above a case list: the vet's cases and the radiologist's queue. */
export function ModalityFilter({ value, onChange, icons }: {
  value: ModalityFilterValue
  onChange: (value: ModalityFilterValue) => void
  icons?: Record<ModalityFilterValue, ReactNode>
}) {
  const { t } = useLocale()
  return (
    <div role="radiogroup" aria-label={t('review.filterModalityLabel')} className="inline-flex gap-1 rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
      {MODALITIES.map((m) => {
        const active = value === m
        return (
          <button
            key={m || 'all'}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(m)}
            className={`${icons ? 'inline-flex items-center gap-1.5 ' : ''}rounded-lg px-3 py-1.5 text-sm font-medium transition ${
              active
                ? 'bg-teal-600 text-white shadow-[0_4px_12px_-4px_rgba(13,148,136,0.7)]'
                : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            {icons?.[m]}
            {m ? t(`review.modality${m}`) : t('review.allModalities')}
          </button>
        )
      })}
    </div>
  )
}
