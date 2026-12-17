import { useEffect, useState } from 'react'
import { request } from '../../../shared/api/client'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { usePagedRows, type PagedRows, type PageRequest } from '../../../shared/hooks/usePagedRows'
import type { BackendCaseSummary, VetCase } from '../../../shared/types'
import type { QueueView } from './queueFilters'

/**
 * Radiologist worklist requests (#368): the server pages, sorts and counts the queue, so a
 * clinic with thousands of waiting cases opens with one page and the tab counters.
 */

export const WORKLIST_PAGE_SIZE = 50

export type WorklistQuery = {
  view: QueueView
  /** Search text (already trimmed and debounced by the screen). */
  q: string
  /** '' = every modality. */
  modality: string
  /** The caller's id, for the "assigned to me" tab. */
  me: string
}

/**
 * The query a worklist tab asks for, or ``null`` when there is nothing to ask: without the
 * caller's id "assigned to me" would send an empty filter and list everyone's cases.
 */
export function worklistQueryFor(view: QueueView, q: string, modality: string, me: string): WorklistQuery | null {
  if (view === 'mine' && !me) return null
  return { view, q, modality, me }
}

export function worklistParams(query: WorklistQuery): URLSearchParams {
  const params = new URLSearchParams({ status: 'awaiting_review' })
  if (query.modality) params.set('modality', query.modality)
  if (query.q) params.set('q', query.q)
  if (query.view === 'urgent') {
    params.append('priority', 'stat')
    params.append('priority', 'urgent')
  } else if (query.view === 'sla') {
    params.set('sla', 'true')
  } else if (query.view === 'mine') {
    params.set('assigned_to', query.me)
  }
  // The "time running out" tab lists the least time left first; the others the latest arrival.
  params.set('sort', query.view === 'sla' ? 'worklist_due' : 'worklist')
  return params
}

export async function pageWorklist(page: PageRequest, query: WorklistQuery): Promise<{ items: BackendCaseSummary[]; total: number }> {
  const params = worklistParams(query)
  params.set('limit', String(page.limit))
  if (page.offset) params.set('offset', String(page.offset))
  let total = Number.NaN
  const items = await request<BackendCaseSummary[]>(`/cases/worklist?${params}`, {
    signal: page.signal,
    onHeaders: (h) => {
      total = Number(h.get('X-Total-Count'))
    },
  })
  return { items, total: Number.isFinite(total) ? total : items.length }
}

export type WorklistCounts = {
  all: number
  urgent: number
  sla: number
  mine: number
  /** Whole queue, whatever the search. */
  by_modality: Record<string, number>
  /** Whole queue, whatever the search. */
  by_region: Record<string, number>
}

export async function fetchWorklistCounts(
  query: Pick<WorklistQuery, 'q' | 'modality'>,
  signal?: AbortSignal,
): Promise<WorklistCounts> {
  const params = new URLSearchParams({ status: 'awaiting_review' })
  if (query.modality) params.set('modality', query.modality)
  if (query.q) params.set('q', query.q)
  return request<WorklistCounts>(`/cases/worklist/counts?${params}`, { signal })
}

/** The worklist rows of ``query`` from the server, one page at a time. */
export function useServerWorklist(query: WorklistQuery | null, pageSize = WORKLIST_PAGE_SIZE): PagedRows<VetCase> {
  return usePagedRows(
    query === null ? null : JSON.stringify(query),
    async (page) => {
      const res = await pageWorklist(page, query as WorklistQuery)
      return { items: res.items.map(summaryToVetCase), total: res.total }
    },
    pageSize,
  )
}

/** Tab counters for the search and modality; ``null`` until loaded or on error. */
export function useWorklistCounts(
  q: string,
  modality: string,
  nonce: number,
): { counts: WorklistCounts | null; error: string | null } {
  const [counts, setCounts] = useState<WorklistCounts | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const c = new AbortController()
    fetchWorklistCounts({ q, modality }, c.signal)
      .then((r) => {
        setCounts(r)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!c.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      })
    return () => c.abort()
  }, [q, modality, nonce])
  return { counts, error }
}
