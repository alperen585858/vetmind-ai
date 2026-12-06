import type { VetCase } from '../../../shared/types'

export type PipelineStage = 'draft' | 'ai' | 'review' | 'ready' | 'shared'

/** Where a case is on the way from the vet's draft to a report shared with the owner. */
export function pipelineStage(c: VetCase): PipelineStage | null {
  switch (c.status) {
    case 'taslak':
      return 'draft'
    case 'isleniyor':
    case 'ai_analizi':
    case 'analiz_basarisiz':
      return 'ai'
    case 'uzman_incelemesinde':
    case 'revizyon':
    case 'manuel_inceleme':
      return 'review'
    case 'onaylandi':
      return c.reportDeliveredAt ? 'shared' : 'ready'
    default:
      return null
  }
}

export type OverviewStep = 'preparing' | 'review' | 'ready' | 'shared'

/** Dashboard overview: draft and AI analysis are shown together as "preparing". */
export function overviewCounts(cases: VetCase[]): Record<OverviewStep, number> {
  const out = { preparing: 0, review: 0, ready: 0, shared: 0 }
  for (const c of cases) {
    const stage = pipelineStage(c)
    if (stage === 'draft' || stage === 'ai') out.preparing += 1
    else if (stage) out[stage] += 1
  }
  return out
}

/** Cases sent per week for the last `weeks` weeks (oldest first); `start` is the week's Monday. */
export function weeklySent(cases: VetCase[], weeks = 8, now = new Date()): { start: Date; count: number }[] {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const out = Array.from({ length: weeks }, (_, i) => {
    const start = new Date(monday)
    start.setDate(monday.getDate() - (weeks - 1 - i) * 7)
    return { start, count: 0 }
  })
  const first = out[0].start.getTime()
  for (const c of cases) {
    if (c.status === 'iptal') continue
    const at = Date.parse(c.createdAt)
    if (!(at >= first)) continue
    const idx = Math.floor((at - first) / (7 * 86_400_000))
    if (idx >= 0 && idx < weeks) out[idx].count += 1
  }
  return out
}

export type SpeciesKey = 'dog' | 'cat' | 'other'

/** How many cases per species (cancelled ones left out). */
export function speciesMix(cases: VetCase[]): Record<SpeciesKey, number> {
  const out = { dog: 0, cat: 0, other: 0 }
  for (const c of cases) {
    if (c.status === 'iptal') continue
    const s = c.patient?.species
    out[s === 'Köpek' ? 'dog' : s === 'Kedi' ? 'cat' : 'other'] += 1
  }
  return out
}

/** Newest cases, cancelled ones left out. */
export function latestCases(cases: VetCase[], limit = 5): VetCase[] {
  return cases
    .filter((c) => c.status !== 'iptal')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit)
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
