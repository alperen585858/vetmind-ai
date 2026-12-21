import {
  REFERENCE_ERROR_CATEGORIES,
  REFERENCE_ERROR_SOURCES,
  type ReferenceErrorCategory,
  type ReferenceErrorSource,
  type ReferenceEvalRun,
  type ReferenceSourceCounts,
} from '../../../shared/api'

export type SourceCell = Record<ReferenceErrorSource, { significant: number; minor: number }>

function cell(counts: ReferenceSourceCounts, categories: readonly ReferenceErrorCategory[]): SourceCell {
  const sum = (bucket: 'significant' | 'minor', source: ReferenceErrorSource) =>
    categories.reduce((n, category) => n + (counts[bucket][category]?.[source] ?? 0), 0)
  return Object.fromEntries(
    REFERENCE_ERROR_SOURCES.map((source) => [source, { significant: sum('significant', source), minor: sum('minor', source) }]),
  ) as SourceCell
}

/** Errors of a run by source: per error type, per case and together. Null when nothing is known. */
export function sourceRows(run: ReferenceEvalRun) {
  const summary = run.summary.error_sources
  if (!summary) return null
  return {
    categories: REFERENCE_ERROR_CATEGORIES.map((category) => ({ category, cell: cell(summary.categories, [category]) })),
    cases: (run.cases ?? []).flatMap((c) =>
      c.sources ? [{ caseId: c.case_id, cell: cell(c.sources, REFERENCE_ERROR_CATEGORIES) }] : [],
    ),
    total: cell(summary.categories, REFERENCE_ERROR_CATEGORIES),
  }
}
