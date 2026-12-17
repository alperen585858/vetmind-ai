import { aiOriginalSections } from '../../../shared/api/reports'
import type { BackendDraftReport, CaseStatus, ReportSections, SectionKey } from '../../../shared/types'

/** The sections a draft save sends; differentials are not saved with the draft. */
const SAVED_SECTIONS: SectionKey[] = ['klinikOzet', 'bulgular', 'degerlendirme', 'oneriler']

const norm = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim()

/** Same text in every saved section, ignoring spacing and line breaks. */
export function sameReportText(a: ReportSections | undefined | null, b: ReportSections | undefined | null): boolean {
  if (!a || !b) return a === b
  return SAVED_SECTIONS.every((key) => norm(a[key]) === norm(b[key]))
}

export type ApprovalChecks = {
  /** The report still holds the AI draft word for word. */
  aiUnchanged: boolean
  /** The case has images, and none was shown in the viewer during this visit. */
  noImageViewed: boolean
}

/** What the approve dialog must point out before a specialist signs. */
export function approvalChecks(input: {
  text: ReportSections | undefined | null
  draft: BackendDraftReport | undefined | null
  imagesAvailable: boolean
  imagesShown: number
}): ApprovalChecks {
  const ai = aiOriginalSections(input.draft)
  return {
    aiUnchanged: Boolean(ai && input.text && sameReportText(input.text, ai)),
    noImageViewed: input.imagesAvailable && input.imagesShown === 0,
  }
}

export const needsAcknowledgement = (c: ApprovalChecks) => c.aiUnchanged || c.noImageViewed

/** Cases whose draft takes no more writes from the editor. */
const NO_DRAFT_WRITES: ReadonlySet<CaseStatus> = new Set(['onaylandi', 'reddedildi', 'iptal'])

/**
 * May the editor save this text by itself? Never for a case that is not on the server, an
 * approved / rejected / cancelled case, an immutable report, or the very text that was just
 * sent with a reject (a new edit after a failed reject saves again).
 */
export function canAutosave(input: {
  caseKey: string
  status: CaseStatus | undefined
  immutable: boolean
  sections: ReportSections | undefined | null
  rejectedWith?: ReportSections | null
}): boolean {
  if (!input.caseKey.startsWith('case-') || !input.sections) return false
  if (!input.status || input.immutable || NO_DRAFT_WRITES.has(input.status)) return false
  if (input.rejectedWith && sameReportText(input.rejectedWith, input.sections)) return false
  return true
}
