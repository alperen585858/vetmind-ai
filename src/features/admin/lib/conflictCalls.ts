import type { TranslateFn } from '../../../i18n'
import type { ModelConflictCalls } from '../../../shared/types'

/** Cell text for one model: how its readings fared where the radiologist decided a conflict. */
export function conflictCallsText(calls: ModelConflictCalls | undefined, t: TranslateFn): { short: string; full: string } {
  const total = calls ? calls.held + calls.not_held + calls.neither + calls.cannot_tell : 0
  if (!calls || !total) return { short: '—', full: t('modelReview.conflictsNone') }
  return {
    short: t('modelReview.conflictsShort', { held: calls.held, notHeld: calls.not_held }),
    full: t('modelReview.conflictsFull', { held: calls.held, notHeld: calls.not_held, neither: calls.neither, cannotTell: calls.cannot_tell }),
  }
}
