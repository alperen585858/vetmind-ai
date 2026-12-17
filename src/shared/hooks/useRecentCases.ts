import { useCallback, useEffect, useState } from 'react'
import { pageBackendCases } from '../api/cases'
import { summaryToVetCase } from '../lib/caseMapper'
import type { VetCase } from '../types'

export type RecentCasesFilter = { assigned_to?: string; submitted_by?: string; q?: string }

/**
 * The newest ``limit`` visible cases from the server (#368), optionally one person's or a search.
 * ``filter`` null asks nothing (the person is not known yet). ``rows`` is null until loaded
 * and after a failure.
 */
export function useRecentCases(limit: number, filter: RecentCasesFilter | null = {}) {
  const [rows, setRows] = useState<VetCase[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const assignedTo = filter?.assigned_to
  const submittedBy = filter?.submitted_by
  const q = filter?.q?.trim() || undefined
  const off = filter === null
  useEffect(() => {
    setRows(null)
    if (off) return
    const c = new AbortController()
    pageBackendCases({ limit, sort: 'created_desc', q, assigned_to: assignedTo, submitted_by: submittedBy, signal: c.signal })
      .then((page) => {
        setRows(page.items.map(summaryToVetCase))
        setError(null)
      })
      .catch((err: unknown) => {
        if (c.signal.aborted) return
        setRows(null)
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => c.abort()
  }, [limit, q, assignedTo, submittedBy, off, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { rows, error, reload }
}
