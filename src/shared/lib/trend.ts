import type { TranslateFn } from '../../i18n'
import type { CaseTrendDay } from '../api/cases'

/** One point of the dashboards' 7-day chart (keys kept for the chart components). */
export type TrendPoint = { key: string; label: string; yeni: number; tamamlanan: number; inceleme: number }

function localKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The chart's points from the server's per-day counts (#368). Before they arrive (``null``)
 * the last ``days`` local days are shown empty, so the axis does not jump.
 */
export function trendPoints(rows: CaseTrendDay[] | null, t: TranslateFn, days = 7, now = new Date()): TrendPoint[] {
  const byDay = new Map((rows ?? []).map((r) => [r.day, r]))
  const out: TrendPoint[] = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now)
    d.setDate(now.getDate() - i)
    const key = localKey(d)
    const row = byDay.get(key)
    out.push({
      key,
      label: `${d.getDate()} ${t(`format.month${d.getMonth() + 1}`)}`,
      yeni: row?.created ?? 0,
      tamamlanan: row?.approved ?? 0,
      inceleme: row?.in_review ?? 0,
    })
  }
  return out
}
