import { useCallback, useEffect, useState } from 'react'
import { fetchVetOverview, type VetOverview } from '../../../shared/api/cases'

/**
 * The vet dashboard from the server (#368), so a large clinic is counted in full. ``overview``
 * is null until loaded; a failed refresh keeps the last one (``error`` says why).
 */
export function useVetOverview() {
  const [overview, setOverview] = useState<VetOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    fetchVetOverview(c.signal)
      .then((v) => {
        setOverview(v)
        setError(null)
      })
      .catch((err: unknown) => {
        if (c.signal.aborted) return
        // What was shown stays; the screen says it could not refresh.
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => c.abort()
  }, [tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { overview, error, reload }
}
