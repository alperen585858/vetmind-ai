import { useEffect, useState } from 'react'
import { usePagedRows, type PagedRows } from '../../../shared/hooks/usePagedRows'
import { fetchCaseListCounts, pageCaseList } from './caseListApi'
import type { CaseListCounts, CaseListFilters } from './caseListApi'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import type { CaseStatus, VetCase } from '../../../shared/types'
import { AWAITING_REPORT_FILTER, OVERDUE_FILTER } from '../../../shared/lib/caseStatusMap'

export const LIST_PAGE_SIZE = 50

/** No longer awaiting a report (the opposite of isAwaitingReport). */
const FINISHED = ['approved', 'rejected', 'cancelled']

/** List status → backend lifecycle statuses (inverse of caseStatusFromLifecycle). */
const BACKEND_STATUS: Record<CaseStatus, string[]> = {
  taslak: ['created', 'awaiting_classification_confirmation'],
  isleniyor: [], // documents being read in this browser; never a server status
  ai_analizi: ['analyzing'],
  uzman_incelemesinde: ['awaiting_review'],
  onaylandi: ['approved'],
  reddedildi: ['rejected'],
  revizyon: ['revision_requested'],
  analiz_basarisiz: ['failed'],
  manuel_inceleme: ['manual_review'],
  iptal: ['cancelled'],
}

const BACKEND_SPECIES: Record<string, 'canine' | 'feline' | 'other'> = { Köpek: 'canine', Kedi: 'feline', Diğer: 'other' }

export type ListFilterState = {
  status: CaseStatus | '' | 'failed' | typeof AWAITING_REPORT_FILTER | typeof OVERDUE_FILTER
  species: string
  modality: string
  expert: string
  sender: string
  urgentOnly: boolean
  q: string
}

/**
 * The list screen's filters as server query parameters (#343), same rules as before:
 * cancelled drafts only under their own filter, "urgent" = STAT/Acil and not finished.
 * ``null`` = nothing on the server can match (a browser-only status).
 */
export function toCaseListFilters(f: ListFilterState): CaseListFilters | null {
  const out: CaseListFilters = {}
  const exclude = new Set<string>()
  if (!f.status) exclude.add('cancelled')
  else if (f.status === 'failed') out.status = ['failed', 'rejected']
  else if (f.status === AWAITING_REPORT_FILTER) FINISHED.forEach((s) => exclude.add(s))
  else if (f.status === OVERDUE_FILTER) out.overdue = true
  else {
    const statuses = BACKEND_STATUS[f.status]
    if (!statuses?.length) return null
    out.status = statuses
  }
  if (f.urgentOnly) {
    out.priority = ['stat', 'urgent']
    FINISHED.forEach((s) => exclude.add(s))
  }
  if (exclude.size) out.exclude_status = [...exclude].sort()
  if (f.species && BACKEND_SPECIES[f.species]) out.species = [BACKEND_SPECIES[f.species]]
  if (f.modality) out.modality = [f.modality]
  if (f.expert) out.assigned_to = f.expert
  if (f.sender) out.submitted_by = f.sender
  if (f.q.trim()) out.q = f.q.trim()
  return out
}

export type ServerCaseList = PagedRows<VetCase>

/**
 * One page of the filtered list from the server, more on request. A failed request keeps
 * ``error`` set and leaves the rows already shown, so the screen shows the error and a retry
 * instead of an empty list.
 */
export function useServerCaseList(filters: CaseListFilters | null, pageSize = LIST_PAGE_SIZE): ServerCaseList {
  return usePagedRows(
    filters === null ? null : JSON.stringify(filters),
    async (page) => {
      const res = await pageCaseList(page, filters ?? {})
      return { items: res.items.map(summaryToVetCase), total: res.total }
    },
    pageSize,
  )
}

/** The list cards' counters over every visible case; ``null`` until loaded or on error. */
export function useCaseListCounts(nonce: number): { counts: CaseListCounts | null; error: string | null } {
  const [counts, setCounts] = useState<CaseListCounts | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const c = new AbortController()
    fetchCaseListCounts(c.signal)
      .then((r) => {
        setCounts(r)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!c.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      })
    return () => c.abort()
  }, [nonce])
  return { counts, error }
}
