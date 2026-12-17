import { useCallback, useEffect, useMemo, useState } from 'react'
import { fetchCaseListCounts, type CaseListCounts } from '../api/cases'
import { caseStatusFromLifecycle } from '../lib/caseMapper'
import type { CaseStatus } from '../types'

/** Server counters by screen status: lifecycle statuses that share a screen status are added up. */
export function screenStatusCounts(byStatus: Record<string, number>): Partial<Record<CaseStatus, number>> {
  const out: Partial<Record<CaseStatus, number>> = {}
  for (const [lifecycle, n] of Object.entries(byStatus)) {
    const s = caseStatusFromLifecycle(lifecycle)
    out[s] = (out[s] ?? 0) + n
  }
  return out
}

/**
 * Case counters over every visible case, counted on the server (#368), so a large clinic is
 * counted in full. ``counts`` is null until loaded and after a failure (``error`` says why).
 */
export function useCaseListCounts() {
  const [counts, setCounts] = useState<CaseListCounts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    fetchCaseListCounts(c.signal)
      .then((v) => {
        setCounts(v)
        setError(null)
      })
      .catch((err: unknown) => {
        if (c.signal.aborted) return
        setCounts(null)
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => c.abort()
  }, [tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  const byScreen = useMemo(() => (counts ? screenStatusCounts(counts.by_status) : null), [counts])
  return { counts, byScreen, error, reload }
}
