import type { TranslateFn } from '../../../i18n'
import type { ModelSelfCheck } from '../../../shared/types'

/** Cell text for one model: how often its reading fields went against the finding's own text. */
export function selfCheckText(check: ModelSelfCheck | undefined, t: TranslateFn): { short: string; full: string } {
  if (!check || !check.with_fields) return { short: '—', full: t('modelReview.selfCheckNone') }
  return {
    short: t('modelReview.selfCheckShort', { n: check.against_text, of: check.with_fields }),
    full: t('modelReview.selfCheckFull', {
      n: check.against_text,
      of: check.with_fields,
      cases: check.cases,
      casesAgainst: check.cases_against,
    }),
  }
}
