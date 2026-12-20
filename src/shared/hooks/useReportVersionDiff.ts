import { useEffect, useState } from 'react'
import { getReportVersion } from '../api'
import type { BackendDraftReport } from '../types'

export type ReportVersionPair = { caseId: string; left: number; right: number }

type Loaded = { key: string; left: BackendDraftReport; right: BackendDraftReport }

/**
 * The texts of two report versions, or ``null`` to ask for nothing. A result belongs to the pair
 * it was asked for: after another choice it is gone at once, and a late answer or error of the
 * earlier pair changes nothing (#413, #414).
 */
export function useReportVersionDiff(pair: ReportVersionPair | null) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const { caseId = '', left = 0, right = 0 } = pair ?? {}
  const key = pair ? `${caseId}|${left}|${right}` : null

  useEffect(() => {
    if (!key) return
    let cancelled = false
    setFailed(null)
    void Promise.all([getReportVersion(caseId, left), getReportVersion(caseId, right)])
      .then(([a, b]) => {
        if (!cancelled) setLoaded({ key, left: a.content, right: b.content })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoaded(null)
        setFailed({ key, error })
      })
    return () => {
      cancelled = true
    }
  }, [key, caseId, left, right, attempt])

  const result = key && loaded?.key === key ? loaded : null
  const error = key && failed?.key === key ? failed.error : null
  return { result, error, loading: Boolean(key) && !result && !error, retry: () => setAttempt((n) => n + 1) }
}
