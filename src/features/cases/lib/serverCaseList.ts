import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCaseListCounts, pageBackendCases } from '../../../shared/api'
import type { CaseListCounts, CaseListFilters } from '../../../shared/api'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import type { CaseStatus, VetCase } from '../../../shared/types'
import { AWAITING_REPORT_FILTER, OVERDUE_FILTER } from './caseStatusMap'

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

export type ServerCaseList = {
  rows: VetCase[]
  total: number
  loading: boolean
  loadingMore: boolean
  error: string | null
  loadMore: () => void
  reload: () => void
}

/**
 * One page of the filtered list from the server, more on request. A failed request keeps
 * ``error`` set and leaves the rows already shown, so the screen shows the error and a retry
 * instead of an empty list.
 */
export function useServerCaseList(filters: CaseListFilters | null, pageSize = LIST_PAGE_SIZE): ServerCaseList {
  const key = JSON.stringify(filters)
  const [rows, setRows] = useState<VetCase[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const gen = useRef(0)
  const ctrl = useRef<AbortController | null>(null)

  useEffect(() => {
    const mine = ++gen.current
    ctrl.current?.abort()
    if (filters === null) {
      setRows([])
      setTotal(0)
      setError(null)
      setLoading(false)
      return
    }
    const c = new AbortController()
    ctrl.current = c
    setLoading(true)
    setError(null)
    pageBackendCases({ limit: pageSize, sort: 'created_desc', signal: c.signal }, filters)
      .then((page) => {
        if (mine !== gen.current) return
        setRows(page.items.map(summaryToVetCase))
        setTotal(page.total)
      })
      .catch((err: unknown) => {
        if (mine !== gen.current || c.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (mine === gen.current) setLoading(false)
      })
    return () => c.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ``key`` is the filters' value
  }, [key, nonce, pageSize])

  const loadMore = useCallback(() => {
    if (filters === null || loadingMore) return
    const mine = gen.current
    setLoadingMore(true)
    setError(null)
    pageBackendCases({ limit: pageSize, offset: rows.length, sort: 'created_desc' }, filters)
      .then((page) => {
        if (mine !== gen.current) return
        setRows((prev) => {
          const seen = new Set(prev.map((r) => r.id))
          return [...prev, ...page.items.map(summaryToVetCase).filter((r) => !seen.has(r.id))]
        })
        setTotal(page.total)
      })
      .catch((err: unknown) => {
        if (mine === gen.current) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (mine === gen.current) setLoadingMore(false)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ``key`` is the filters' value
  }, [key, rows.length, loadingMore, pageSize])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { rows, total, loading, loadingMore, error, loadMore, reload }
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
