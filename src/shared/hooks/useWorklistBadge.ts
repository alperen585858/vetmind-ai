import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { fetchWorklistCounts } from '../api/cases'

/**
 * Cases waiting in the radiologist's worklist, counted on the server (#368). Read again on
 * every page change, so the menu badge follows approvals without a full case list.
 */
export function useWorklistBadge(enabled: boolean): number {
  const { pathname } = useLocation()
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const c = new AbortController()
    fetchWorklistCounts({}, c.signal)
      .then((r) => setCount(r.all))
      .catch(() => {
        // Keep the last count; the worklist page shows its own error.
      })
    return () => c.abort()
  }, [enabled, pathname])
  return enabled ? count : 0
}
