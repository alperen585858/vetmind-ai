import type { BackendDraftReport } from '../../../shared/types'
import { selectCitedPassages } from '../../../shared/ui/RagCitations'

export interface ReportSourceItem {
  /** The [S#] label the draft text uses; null for older drafts that did not record it. */
  alias: string | null
  title: string
  section: string
  passage: string
}

/** A draft the specialist started by hand is not AI output. Unknown origin counts as AI. */
export function isAiDraft(draft: BackendDraftReport | null | undefined): boolean {
  return Boolean(draft) && draft?.generation?.source_kind?.toLowerCase() !== 'manual'
}

/** The box may be one closed line only when it carries no warning the specialist must see. */
export function canFoldSources(sources: { state: string; limited: boolean }): boolean {
  return sources.state === 'cited' && !sources.limited
}

/**
 * Knowledge-base passages behind an AI draft, for the box above the report editor.
 * cited: the passages the draft uses; retrieved: an older draft that did not record which
 * ones it used, so every retrieved passage is listed; none: the search found nothing;
 * unrecorded: the draft holds no record of a search. limited: the search could not read the
 * reference book or failed (model server down), so "none" may only mean the search was narrow.
 */
export function reportSources(
  draft: BackendDraftReport | null | undefined,
): { state: 'cited' | 'retrieved' | 'none' | 'unrecorded'; items: ReportSourceItem[]; limited: boolean } | null {
  if (!draft) return null
  const limited = draft.generation?.rag_search_limited === true
  // No field at all: the draft never recorded a search, which is not "no sources used".
  if (draft.rag_citations == null) return { state: 'unrecorded', items: [], limited }
  const { cited, legacyAllRetrieved } = selectCitedPassages(draft.rag_citations, draft.used_passage_ids)
  if (!cited.length) return { state: 'none', items: [], limited }
  const aliasOf = new Map<string, string>()
  for (const [alias, ref] of Object.entries(draft.citation_map ?? {})) {
    if (alias.startsWith('S') && !aliasOf.has(ref)) aliasOf.set(ref, alias)
  }
  const items = cited.map((c) => ({
    alias: aliasOf.get(c.source_id) ?? null,
    title: c.title,
    section: c.section,
    passage: c.passage,
  }))
  const rank = (a: string | null) => (a ? Number(a.slice(1)) || 0 : Number.MAX_SAFE_INTEGER)
  items.sort((a, b) => rank(a.alias) - rank(b.alias))
  return { state: legacyAllRetrieved ? 'retrieved' : 'cited', items, limited }
}
