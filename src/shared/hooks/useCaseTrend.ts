import { useEffect, useMemo, useState } from 'react'
import { fetchCaseTrend, type CaseTrendDay } from '../api/cases'
import type { TranslateFn } from '../../i18n'
import { trendPoints, type TrendPoint } from '../lib/trend'

/** The dashboards' 7-day case chart, counted on the server over every visible case (#368). */
export function useCaseTrend(t: TranslateFn): TrendPoint[] {
  const [rows, setRows] = useState<CaseTrendDay[] | null>(null)
  useEffect(() => {
    const c = new AbortController()
    fetchCaseTrend(7, c.signal)
      .then(setRows)
      .catch(() => {
        // The chart stays empty; the dashboards' numbers come from their own requests.
      })
    return () => c.abort()
  }, [])
  return useMemo(() => trendPoints(rows, t), [rows, t])
}
