import type { ReportSections } from '../../../shared/types'
import { sameReportText } from './approvalChecks'

/**
 * Unsaved report text, and every text of this reader the server may hold: the one last loaded
 * or saved, and each one sent since, because a request whose answer was lost may have arrived.
 */
type KeptDraft = { sections: ReportSections; bases: (ReportSections | undefined)[] }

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

const withBase = (bases: KeptDraft['bases'], base: ReportSections | undefined) =>
  bases.some((b) => sameReportText(b, base)) ? bases : [...bases, base]

/** Called on every edit, so the text is there whatever happens to the page or the session. */
export function keepDraft(
  reader: string | null | undefined,
  caseId: string,
  sections: ReportSections,
  base: ReportSections | undefined,
) {
  const key = keyOf(reader, caseId)
  kept.set(key, { sections, bases: withBase(kept.get(key)?.bases ?? [], base) })
  watchUnload()
}

/** `sections` goes to the server now: from here on it may hold them. */
export function draftSent(reader: string | null | undefined, caseId: string, sections: ReportSections) {
  const draft = kept.get(keyOf(reader, caseId))
  if (draft) draft.bases = withBase(draft.bases, sections)
}

/** The server confirmed `sections`; text typed since then stays kept, over this text only. */
export function draftSaved(reader: string | null | undefined, caseId: string, sections: ReportSections) {
  const draft = kept.get(keyOf(reader, caseId))
  if (!draft) return
  if (sameReportText(draft.sections, sections)) dropDraft(reader, caseId)
  else draft.bases = [sections]
}

/** Keeps what the loaded editor shows while it is unsaved, and forgets it once nothing is. */
export function syncKeptDraft(
  reader: string | null | undefined,
  caseId: string,
  editor: { text: ReportSections | undefined; saved: ReportSections | undefined; dirty: boolean; caseKnown: boolean },
) {
  if (editor.dirty && editor.text) keepDraft(reader, caseId, editor.text, editor.saved)
  // Undone, approved or rejected: no old text may come back later. Signing out empties the case
  // store (`caseKnown` false), which says nothing about the text.
  else if (editor.caseKnown) dropDraft(reader, caseId)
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
  if (server.writable && draft.bases.some((b) => sameReportText(server.report, b)))
    return { state: 'restore', sections: draft.sections }
  dropDraft(reader, caseId)
  return { state: 'outdated' }
}
