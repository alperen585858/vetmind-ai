export type OverviewStep = 'preparing' | 'review' | 'ready' | 'shared'

export type SpeciesKey = 'dog' | 'cat' | 'other'

/** A server day ("2026-12-14") as a local date, so the chart label never shifts a day. */
export function localDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

/** Whole-number percentages that always add up to 100 (largest remainder), so a legend never shows 101%. */
export function wholePercents(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0)
  if (total <= 0) return values.map(() => 0)
  const raw = values.map((v) => (v / total) * 100)
  const out = raw.map(Math.floor)
  let left = 100 - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) {
    if (left <= 0) break
    out[i] += 1
    left -= 1
  }
  return out
}
