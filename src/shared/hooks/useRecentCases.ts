import { useCallback, useEffect, useState } from 'react'
import { pageBackendCases } from '../api/cases'
import { summaryToVetCase } from '../lib/caseMapper'
import type { VetCase } from '../types'

/** The newest ``limit`` visible cases, from the server (#368). Null until loaded and after a failure. */
export function useRecentCases(limit: number) {
  const [rows, setRows] = useState<VetCase[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    pageBackendCases({ limit, sort: 'created_desc', signal: c.signal })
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
  }, [limit, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { rows, error, reload }
}
