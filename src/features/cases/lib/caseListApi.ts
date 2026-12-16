import { fetchWithAuth, request, throwIfNotOk } from '../../../shared/api/client'
import type { BackendCaseSummary, BackendSpecies } from '../../../shared/types'

/**
 * Case list requests (#343). Kept with the list screen, not in the shared API module, so the
 * first-load bundle does not carry them.
 */

/** Case list filters, applied by the server over every visible case. Lists are ORed. */
export type CaseListFilters = {
  status?: string[]
  exclude_status?: string[]
  /** Awaiting a report and past its review due time. */
  overdue?: boolean
  modality?: string[]
  species?: BackendSpecies[]
  priority?: string[]
  /** Reviewer e-mail, or "unassigned". */
  assigned_to?: string
  /** E-mail of the vet who sent the case. */
  submitted_by?: string
  q?: string
}

export function caseListParams(filters?: CaseListFilters): URLSearchParams {
  const params = new URLSearchParams()
  if (!filters) return params
  for (const key of ['status', 'exclude_status', 'modality', 'species', 'priority'] as const) {
    for (const value of filters[key] ?? []) params.append(key, value)
  }
  if (filters.overdue) params.set('overdue', 'true')
  if (filters.assigned_to) params.set('assigned_to', filters.assigned_to)
  if (filters.submitted_by) params.set('submitted_by', filters.submitted_by)
  if (filters.q?.trim()) params.set('q', filters.q.trim())
  return params
}

export type CaseListPage = { items: BackendCaseSummary[]; total: number }

/** One page of the filtered list, newest first; ``total`` = every matching case. */
export async function pageCaseList(
  page: { limit: number; offset?: number; signal?: AbortSignal },
  filters: CaseListFilters,
): Promise<CaseListPage> {
  const params = caseListParams(filters)
  params.set('limit', String(page.limit))
  if (page.offset) params.set('offset', String(page.offset))
  params.set('sort', 'created_desc')
  let total = Number.NaN
  const items = await request<BackendCaseSummary[]>(`/cases?${params}`, {
    signal: page.signal,
    onHeaders: (h) => {
      total = Number(h.get('X-Total-Count'))
    },
  })
  return { items, total: Number.isFinite(total) ? total : items.length }
}

export type CaseListCounts = {
  all: number
  in_progress: number
  overdue: number
  approved: number
  failed: number
  cancelled: number
  by_status: Record<string, number>
  experts: { id: string; name?: string | null; count: number }[]
}

/** Case list cards over every visible case, counted on the server. */
export async function fetchCaseListCounts(signal?: AbortSignal): Promise<CaseListCounts> {
  return request<CaseListCounts>('/cases/counts', { signal })
}

/** Every visible case matching ``filters`` as CSV, built on the server. */
export async function downloadCaseListCsv(filters: CaseListFilters, lang: 'tr' | 'en'): Promise<Blob> {
  const params = caseListParams(filters)
  params.set('lang', lang)
  params.set('utc_offset_minutes', String(-new Date().getTimezoneOffset()))
  const res = await fetchWithAuth(`/cases/export.csv?${params}`)
  await throwIfNotOk(res, 'Case list export failed')
  return res.blob()
}
