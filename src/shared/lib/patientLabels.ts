import type { TranslateFn } from '../../i18n'

/**
 * Patient fields are stored with Turkish values ('Köpek', 'Erkek', 'Nöroloji'); these turn them
 * into the active language for display. Unknown values pass through unchanged.
 */
export function speciesLabel(species: string | undefined | null, t: TranslateFn): string {
  if (species === 'Köpek') return t('species.dog')
  if (species === 'Kedi') return t('species.cat')
  if (species === 'Diğer') return t('species.other')
  return species ?? ''
}

export function sexLabel(sex: string | undefined | null, t: TranslateFn): string {
  if (sex === 'Erkek') return t('patient.male')
  if (sex === 'Dişi') return t('patient.female')
  return sex ?? ''
}

export function neuteredLabel(neutered: boolean, t: TranslateFn): string {
  return neutered ? t('patient.neutered') : t('patient.intact')
}

/** "Male, neutered" from the parts that were recorded; '' when neither was (never a default). */
export function sexNeuteredLabel(sex: string | undefined | null, neutered: boolean | undefined | null, t: TranslateFn): string {
  const parts = [sexLabel(sex, t), neutered == null ? '' : neuteredLabel(neutered, t)]
  return parts.filter(Boolean).join(', ')
}

export function moduleLabel(module: string | undefined | null, t: TranslateFn): string {
  if (module === 'Nöroloji') return t('modules.noroloji')
  return module ?? ''
}

/** "7 y · 32 kg"; an unknown value (0) shows as "—", and both unknown as a single "—". */
export function ageWeightLabel(age: number | undefined, weight: number | undefined, t: TranslateFn): string {
  if (!age && !weight) return '—'
  if (!weight) return t('cases.detail.ageOnly', { age: age! })
  if (!age) return t('cases.detail.weightOnly', { weight })
  return t('cases.detail.ageWeight', { age, weight })
}
