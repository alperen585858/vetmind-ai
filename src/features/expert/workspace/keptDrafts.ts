import type { ReportSections } from '../../../shared/types'
import { sameReportText } from './approvalChecks'

/** Report text whose save failed, and what the server held when it was typed. */
type KeptDraft = { sections: ReportSections; base: ReportSections | undefined }

/**
 * Unsaved report texts, per reader and case. Outside the component, so leaving the case or
 * signing in again keeps them. This tab's memory only: patient data is not written to disk.
 */
const kept = new Map<string, KeptDraft>()
const keyOf = (reader: string | null | undefined, caseId: string) => `${reader ?? ''}|${caseId}`
/** Closing the tab loses every kept text, whichever case is open. */
const askBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()

function watchUnload() {
  if (kept.size) window.addEventListener('beforeunload', askBeforeUnload)
  else window.removeEventListener('beforeunload', askBeforeUnload)
}

export function keepDraft(reader: string | null | undefined, caseId: string, draft: KeptDraft) {
  kept.set(keyOf(reader, caseId), draft)
  watchUnload()
}

export function dropDraft(reader: string | null | undefined, caseId: string) {
  if (kept.delete(keyOf(reader, caseId))) watchUnload()
}

/**
 * The kept text for a case that was just loaded. `restore`: put it back in the editor.
 * `outdated`: the server's text changed meanwhile, so it must not be written over it.
 */
export function takeKeptDraft(
  reader: string | null | undefined,
  caseId: string,
  server: { report: ReportSections | undefined; writable: boolean },
): { state: 'none' | 'outdated' } | { state: 'restore'; sections: ReportSections } {
  const draft = kept.get(keyOf(reader, caseId))
  if (!draft) return { state: 'none' }
  // The save had arrived after all, only its answer was lost.
  if (sameReportText(server.report, draft.sections)) {
    dropDraft(reader, caseId)
    return { state: 'none' }
  }
  if (server.writable && sameReportText(server.report, draft.base)) return { state: 'restore', sections: draft.sections }
  dropDraft(reader, caseId)
  return { state: 'outdated' }
}
