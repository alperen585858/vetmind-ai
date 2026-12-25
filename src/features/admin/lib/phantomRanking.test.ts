import { describe, expect, it } from 'vitest'
import type { PhantomBenchmarkResult, PhantomModelSummary } from '../../../shared/types'
import { caseOutcomes, hasFieldReadings, phantomRows, toneOf } from './phantomRanking'

const tally = (correct: number, other = 0) => ({ correct, wrong: other, mixed: 0, mirrored: 0, silent: 0 })

function summary(over: Partial<PhantomModelSummary> & { correct?: number; graded?: number } = {}): PhantomModelSummary {
  const { correct = 5, graded = 10, ...rest } = over
  return {
    batches: 10,
    answered: 10,
    empty: 0,
    failed: 0,
    timed_out: 0,
    first_batch_s: 40,
    batch_median_s: 20,
    aspects: {},
    total: tally(correct, graded - correct),
    lesions: { expected: 2, correct_side: 1, mirrored: 0, no_side: 0, missed: 1, located: 0, false_lesion: 0 },
    normal_case_findings: 0,
    noticed_synthetic_cases: 0,
    declined_cases: 0,
    accuracy: graded ? correct / graded : null,
    contradictions: 0,
    ...rest,
  }
}

function result(models: [string, PhantomModelSummary][]): PhantomBenchmarkResult {
  return {
    file: 'phantom-x.json',
    created_at: 'now',
    provider: 'ollama',
    label: '',
    prompt_version: 'v',
    slices: 8,
    images_per_batch: 4,
    disclaimer_tr: '',
    disclaimer_en: '',
    cases: [1, 2, 3, 4, 5].map((n) => ({ case_id: `c${n}`, title_tr: '', title_en: '', truth: {}, lesion_side: null })),
    models: models.map(([model, s]) => ({ model, summary: s, cases: [] })),
  }
}

describe('phantomRows', () => {
  it('puts the model with more right readings first and marks it best', () => {
    const rows = phantomRows(result([['a', summary({ correct: 4 })], ['b', summary({ correct: 8 })]]))
    expect(rows.map((r) => [r.model, r.best])).toEqual([
      ['b', true],
      ['a', false],
    ])
    expect(rows[0]).toMatchObject({ correct: 8, graded: 10, lesionRight: 1, lesionExpected: 2, status: 'ok' })
  })

  it('breaks a tie on accuracy with fewer self-contradictions, and calls a full tie no best', () => {
    const tied = phantomRows(result([['a', summary({ contradictions: 2 })], ['b', summary({ contradictions: 0 })]]))
    expect(tied.map((r) => [r.model, r.best])).toEqual([
      ['b', true],
      ['a', false],
    ])
    const same = phantomRows(result([['a', summary()], ['b', summary({ batch_median_s: 5 })]]))
    expect(same.map((r) => r.model)).toEqual(['b', 'a'])
    expect(same.some((r) => r.best)).toBe(false)
  })

  it('never ranks a model that failed or declined above one that read the phantoms', () => {
    const rows = phantomRows(
      result([
        ['dead', summary({ answered: 0, failed: 10, correct: 0, accuracy: null })],
        ['shy', summary({ declined_cases: 5, correct: 9 })],
        ['weak', summary({ correct: 1, failed: 2 })],
      ]),
    )
    expect(rows.map((r) => [r.model, r.status, r.best])).toEqual([
      ['weak', 'partial', true],
      ['shy', 'declined', false],
      ['dead', 'failed', false],
    ])
  })

  it('gives no best to a model that got nothing right', () => {
    expect(phantomRows(result([['a', summary({ correct: 0 })]]))[0].best).toBe(false)
  })

  it('counts mirrored sides from aspects and lesions together', () => {
    const s = summary()
    s.total.mirrored = 1
    s.lesions.mirrored = 2
    expect(phantomRows(result([['a', s]]))[0].mirrored).toBe(3)
  })
})

describe('field readings', () => {
  it('counts the readings given as fields and how often a field said the opposite of its text', () => {
    const withFields = summary({ correct: 5, graded: 7, fields: { correct: 5, wrong: 1, mixed: 0, mirrored: 1, silent: 0 }, field_accuracy: 5 / 7, field_text_disagree: 2 })
    const rows = phantomRows(result([['m', withFields]]))
    expect(rows[0]).toMatchObject({ fieldCorrect: 5, fieldGraded: 7, fieldTextDisagree: 2 })
    expect(rows[0].fieldAccuracy).toBeCloseTo(5 / 7)
    expect(hasFieldReadings(rows)).toBe(true)
  })

  it('shows no field column for a run from before the fields (older saved results)', () => {
    const rows = phantomRows(result([['old', summary({ correct: 3, graded: 4 })]]))
    expect(rows[0]).toMatchObject({ fieldGraded: 0, fieldAccuracy: null, fieldTextDisagree: 0 })
    expect(hasFieldReadings(rows)).toBe(false)
  })
})

describe('caseOutcomes', () => {
  const view = {
    case_id: 'c',
    aspects: { sym: { expected: 'simetrik', readings: ['simetrik'], outcome: 'correct' as const } },
    lesion: { expected: null, outcome: 'none' as const, located: false },
    findings: 0,
    noticed_synthetic: false,
    declined: false,
  }

  it('lists the graded aspects in order, a missing one as silent, the lesion only when it matters', () => {
    expect(caseOutcomes(['sym', 'mid'], false, view)).toEqual([
      { key: 'sym', outcome: 'correct', tone: 'good' },
      { key: 'mid', outcome: 'silent', tone: 'quiet' },
    ])
    const invented = { ...view, lesion: { expected: null, outcome: 'false_lesion' as const, located: false } }
    expect(caseOutcomes(['sym'], false, invented).slice(-1)[0]).toEqual({ key: 'lesion', outcome: 'false_lesion', tone: 'bad' })
    expect(caseOutcomes(['sym'], true, undefined)).toEqual([])
  })

  it('tones', () => {
    expect([toneOf('mixed'), toneOf('mirrored'), toneOf('no_side'), toneOf('x')]).toEqual(['mixed', 'bad', 'mixed', 'quiet'])
  })
})
