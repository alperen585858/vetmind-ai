import type { ModelReviewArea, ModelReviewSummary } from '../../../shared/types'

export type ReviewModel = ModelReviewSummary['models'][number]
export type AreaRow = { name: string; cells: (ModelReviewArea | null)[] }

export const reviewModelKey = (m: ReviewModel) => `${m.model_id}|${m.model_version}|${m.source}`
export const rated = (a: ModelReviewArea) => a.correct + a.partially_correct + a.incorrect

/** Lines of one table cell. No "0 of 0 decisions" when the radiologist only recorded misses. */
export function cellParts(a: ModelReviewArea): ('wrong' | 'partly' | 'missed')[] {
  return [
    ...(rated(a) ? (['wrong'] as const) : []),
    ...(a.partially_correct ? (['partly'] as const) : []),
    ...(a.missed ? (['missed'] as const) : []),
  ]
}
const errors = (a: ModelReviewArea | null) => (a ? a.incorrect + (a.missed ?? 0) : 0)

/** Models with at least one counted decision; one column each, never pooled across sources. */
export const areaModels = (data: ModelReviewSummary) => data.models.filter((m) => m.areas?.length)

/** One row per region or kind of finding, most recorded errors first. Order says where to look, not who is better. */
export function areaRows(models: ReviewModel[], by: ModelReviewArea['by']): AreaRow[] {
  const names = new Set(models.flatMap((m) => (m.areas ?? []).filter((a) => a.by === by).map((a) => a.name)))
  const total = (r: AreaRow) => r.cells.reduce((n, c) => n + errors(c), 0)
  return [...names]
    .map((name) => ({ name, cells: models.map((m) => m.areas?.find((a) => a.by === by && a.name === name) ?? null) }))
    .sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name))
}
