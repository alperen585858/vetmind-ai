import { describe, expect, it } from 'vitest'
import type { ReferenceEvalRun } from '../../../shared/api'
import { sourceRows } from './errorSources'

const counts = {
  significant: { false_finding: { reading: 2, writing: 1 }, missed_finding: { unclear: 1 } },
  minor: { false_finding: { writing: 1 } },
}
const run = (error_sources: unknown, cases?: unknown) =>
  ({ label: 'm', summary: { error_sources }, cases }) as unknown as ReferenceEvalRun

describe('sourceRows', () => {
  it('adds errors up by type, by case and in total', () => {
    const rows = sourceRows(run({ n_cases: 1, n_unknown: 1, categories: counts }, [
      { case_id: 'a', sources: counts }, { case_id: 'b', sources: null },
    ]))!
    expect(rows.categories.map((r) => r.category)).toEqual(['false_finding', 'missed_finding', 'wrong_location', 'wrong_severity'])
    expect(rows.categories[0]!.cell).toEqual({
      reading: { significant: 2, minor: 0 }, writing: { significant: 1, minor: 1 }, unclear: { significant: 0, minor: 0 },
    })
    expect(rows.total.unclear.significant).toBe(1)
    expect(rows.cases.map((c) => c.caseId)).toEqual(['a']) // b is not shown as a case without errors
  })
  it('is empty for results made before the source was asked', () => {
    expect(sourceRows(run(undefined))).toBeNull()
    expect(sourceRows(run(null))).toBeNull()
  })
})
