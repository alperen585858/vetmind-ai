import type { TranslateFn } from '../../i18n'

const WORDED = new Set([
  'DENIED_SOURCE_PERMISSION_UNVERIFIED',
  'DENIED_CONSENT_UNVERIFIED',
  'DENIED_CLASSIFICATION_UNCONFIRMED',
  'DENIED_STUDY_INTEGRITY',
  'DENIED_PIXEL_OPT_IN',
  'TAG_SPECIES_MISMATCH',
  'TAG_REGION_MISMATCH',
])

/** Why the image model did not read the case, in words. */
export function manualReviewText(reasons: string[] | undefined, t: TranslateFn): string {
  if (!reasons?.length) return t('cases.detail.manualReviewDefault')
  if (reasons.includes('OUTSIDE_AI_MODULE')) return t('aiModules.unsupported')
  const keys = [...new Set(reasons.map((r) => (WORDED.has(r) ? r : 'INPUT_UNSUITABLE')))]
  return t('cases.detail.notRead', { reasons: keys.map((k) => t(`cases.detail.notReadReason.${k}`)).join(', ') })
}
