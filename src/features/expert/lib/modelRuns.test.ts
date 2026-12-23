import { describe, expect, it } from 'vitest'
import type { BackendCaseModelRuns, BackendFinding, BackendModelRun } from '../../../shared/types'
import en from '../../../i18n/en.json'
import tr from '../../../i18n/tr.json'
import { durationText } from '../../../shared/lib/durationText'
import { agreementOf, compareRows, openConflictKeys, overallSource, reportSource, sourceBadge } from './modelRuns'

const f = (model: string, id: string, code: string, over: Partial<BackendFinding> = {}): BackendFinding => ({
  finding_id: id, finding_code: code, description: code, anatomical_location: 'Beyin', finding_status: 'suspected',
  source_model: model, requires_review: true, synthetic: true, ...over,
})
const run = (model: string, findings: BackendFinding[], over: Partial<BackendModelRun> = {}): BackendModelRun => ({
  run_id: `run-${model}`, model_id: model, declared_source_kind: 'mock', source_kind: 'mock',
  outcome: findings.length ? 'findings' : 'no_findings',
  output: { findings, warnings: [] } as unknown as BackendModelRun['output'], ...over,
})
const entry = (runs: BackendModelRun[], conflicts: BackendCaseModelRuns['conflicts'] = []): BackendCaseModelRuns => ({
  job_id: 'j', job_status: 'completed', is_latest: true, runs, conflicts,
})

describe('source labels', () => {
  it('never calls an output real unless the registry says so too', () => {
    expect(sourceBadge(run('a', [], { declared_source_kind: 'real', source_kind: 'real' }))).toBe('real')
    expect(sourceBadge(run('a', [], { declared_source_kind: 'mock', source_kind: 'real' }))).toBe('mismatch')
    expect(sourceBadge(run('a', [], { declared_source_kind: null, source_kind: 'real' }))).toBe('unknown')
    expect(sourceBadge(run('a', [], { declared_source_kind: null, source_kind: 'mock' }))).toBe('mock')
  })
  it('shows the real heading only when every model that ran is real', () => {
    const real = run('a', [], { declared_source_kind: 'real', source_kind: 'real' })
    expect(overallSource([real])).toBe('real')
    expect(overallSource([real, run('b', [])])).toBe('mixed')
    expect(overallSource([run('b', [])])).toBe('mock')
    expect(overallSource([real, run('b', [], { outcome: 'not_run' })])).toBe('real')
    expect(overallSource([run('b', [], { outcome: 'not_run' })])).toBe('unknown')
    expect(overallSource([run('a', [], { declared_source_kind: null, source_kind: 'real' })])).toBe('unknown')
  })
})

describe('compareRows', () => {
  it('puts conflicting findings in one row, first, with both models kept', () => {
    const rows = compareRows(entry(
      [run('a', [f('a', '1', 'X'), f('a', '2', 'MASS')]), run('b', [f('b', '2', 'NO-MASS')])],
      [{ conflict_id: 'c1', members: [{ model_id: 'a', finding_id: '2' }, { model_id: 'b', finding_id: '2' }], reason_codes: ['multi_model', 'opposing_codes'] }],
    ))
    expect(rows.map((r) => r.kind)).toEqual(['conflict', 'single'])
    expect(rows[0]!.cells.a!.map((x) => x.finding_code)).toEqual(['MASS'])
    expect(rows[0]!.cells.b!.map((x) => x.finding_code)).toEqual(['NO-MASS'])
    expect(rows[1]!.cells.b).toEqual([])
  })
  it('merges conflicts that share a finding and loses none', () => {
    const rows = compareRows(entry(
      [run('a', [f('a', '1', 'A')]), run('b', [f('b', '1', 'B')]), run('c', [f('c', '1', 'C')])],
      [
        { conflict_id: 'c1', members: [{ model_id: 'a', finding_id: '1' }, { model_id: 'b', finding_id: '1' }], reason_codes: ['cross_family'] },
        { conflict_id: 'c2', members: [{ model_id: 'c', finding_id: '1' }, { model_id: 'b', finding_id: '1' }], reason_codes: ['opposing_codes'] },
      ],
    ))
    expect(rows).toHaveLength(1)
    expect(Object.values(rows[0]!.cells).flat()).toHaveLength(3)
    expect(rows[0]!.reasonCodes.sort()).toEqual(['cross_family', 'opposing_codes'])
  })
  it('same needs the same status and side; otherwise it differs', () => {
    const one = (over: Partial<BackendFinding>) => compareRows(entry([run('a', [f('a', '1', 'X')]), run('b', [f('b', '1', 'X', over)])]))[0]!.kind
    expect(one({ anatomical_location: ' beyin ' })).toBe('same')
    expect(one({ finding_status: 'uncertain' })).toBe('differs')
    expect(one({ laterality: 'LEFT' })).toBe('differs')
  })
  it('puts matched findings in one row, and a conflict wins over a match', () => {
    const runs = [run('a', [f('a', '1', 'IVDD', { anatomical_location: 'C5-C6' })]), run('b', [f('b', '9', 'DISC_HERNIATION', { anatomical_location: 'C5-6 disk aralığı' })])]
    const members = [{ model_id: 'a', finding_id: '1' }, { model_id: 'b', finding_id: '9' }]
    const rows = compareRows({ ...entry(runs), matches: [{ members }] })
    expect(rows.map((r) => r.kind)).toEqual(['similar'])
    expect(rows[0]!.cells.b!.map((x) => x.finding_id)).toEqual(['9'])
    expect(compareRows(entry(runs)).map((r) => r.kind)).toEqual(['single', 'single'])
    const conflict = { conflict_id: 'c', members, reason_codes: ['opposing_codes'] }
    expect(compareRows({ ...entry(runs, [conflict]), matches: [{ members }] }).map((r) => r.kind)).toEqual(['conflict'])
    runs[1]!.output!.findings[0]!.finding_status = 'uncertain'
    expect(compareRows({ ...entry(runs), matches: [{ members }] })[0]!.kind).toBe('differs')
  })
  it('a failed or not-run model is not shown as having said nothing', () => {
    const failed = run('b', [], { outcome: 'failed', output: null })
    const rows = compareRows(entry([run('a', [f('a', '1', 'X')]), failed]))
    expect(rows[0]!.kind).toBe('only_model')
    expect(Object.keys(rows[0]!.cells)).toEqual(['a'])
  })
})

describe('texts that may not say the same', () => {
  it('a doubted pair is never called the same finding', () => {
    const runs = [run('a', [f('a', '1', 'X')]), run('b', [f('b', '1', 'X')])]
    const members = [{ model_id: 'a', finding_id: '1' }, { model_id: 'b', finding_id: '1' }]
    const [row] = compareRows({ ...entry(runs), doubts: [{ members, reason_codes: ['different_side'] }] })
    expect([row!.kind, row!.reasonCodes]).toEqual(['differs', ['different_side']])
  })
})

describe('conflict rows and decisions', () => {
  const conflict = { conflict_id: 'c1', members: [{ model_id: 'a', finding_id: '2' }, { model_id: 'b', finding_id: '2' }], reason_codes: ['opposing_codes'] }
  const runs = () => [run('a', [f('a', '1', 'X'), f('a', '2', 'MASS')]), run('b', [f('b', '1', 'X'), f('b', '2', 'NO-MASS')])]
  const withRows = (resolved: boolean): BackendCaseModelRuns => ({
    ...entry(runs(), [conflict]),
    conflict_rows: [{ key: 'mc-1', members: conflict.members, reason_codes: ['opposing_codes'], resolved }],
  })
  it('a conflict row carries the backend key, so a decision can name it', () => {
    const [row] = compareRows(withRows(false))
    expect(row!.kind).toBe('conflict')
    expect(row!.conflictKey).toBe('mc-1')
    expect(row!.resolved).toBe(false)
  })
  it('an older backend without rows gives no key, and nothing to decide', () => {
    expect(compareRows(entry(runs(), [conflict]))[0]!.conflictKey).toBeUndefined()
  })
  it('the agreement counts how many conflicts are decided', () => {
    expect(agreementOf(withRows(false))).toMatchObject({ conflicts: 1, resolved: 0 })
    expect(agreementOf(withRows(true))).toMatchObject({ conflicts: 1, resolved: 1 })
  })
})

describe('agreementOf', () => {
  it('counts what the rows show, and a model against itself is no disagreement', () => {
    const runs = [run('a', [f('a', '1', 'X'), f('a', '2', 'M'), f('a', '3', 'P'), f('a', '4', 'Q')]), run('b', [f('b', '1', 'X'), f('b', '2', 'N')])]
    const conflicts = [
      { conflict_id: 'c1', members: [{ model_id: 'a', finding_id: '2' }, { model_id: 'b', finding_id: '2' }], reason_codes: ['opposing_codes'] },
      { conflict_id: 'c2', members: [{ model_id: 'a', finding_id: '3' }, { model_id: 'a', finding_id: '4' }], reason_codes: ['single_model'] },
    ]
    expect(agreementOf(entry(runs, conflicts))).toEqual({ models: 2, noAnswer: 0, unsupported: 0, conflicts: 1, resolved: 0, differs: 0, agree: 1, single: 1 })
  })
  it('one model alone gives nothing to compare; a failed second one is mentioned', () => {
    const one = run('a', [f('a', '1', 'X')])
    expect(agreementOf(undefined)).toBeNull()
    expect(agreementOf(entry([one]))).toBeNull()
    expect(agreementOf(entry([one, run('b', [], { outcome: 'not_run', output: null })]))).toBeNull()
    expect(agreementOf(entry([one, run('b', [], { outcome: 'failed', output: null })]))).toMatchObject({ models: 1, noAnswer: 1 })
  })
  it('a model that cannot read this kind of study is named apart from one that failed', () => {
    const one = run('a', [f('a', '1', 'X')])
    expect(agreementOf(entry([one, run('b', [], { outcome: 'unsupported', output: null })]))).toMatchObject({ models: 1, noAnswer: 0, unsupported: 1 })
  })
})

it('formats durations and leaves a missing one out', () => {
  expect([durationText(0), durationText(840), durationText(12340), durationText(null)]).toEqual(['0 ms', '840 ms', '12.3 s', null])
})

it('has a text in both languages for every code the backend can send', () => {
  const codes = {
    outcome: ['findings', 'no_findings', 'inconclusive', 'unsupported', 'failed', 'timed_out', 'not_run'],
    notRun: ['input_incompatible', 'excluded_by_policy', 'adapter_missing', 'cancelled'],
    error: ['adapter_error', 'unexpected_error', 'timeout', 'reported_failed'],
    status: ['suspected', 'possible', 'uncertain', 'not_assessed'],
    reason: ['opposing_codes', 'cross_family', 'distinct_codes', 'opposing_status', 'opposing_laterality', 'same_sop_divergent', 'different_side', 'may_be_denied'],
  }
  for (const lang of [tr, en] as unknown as { modelRuns: Record<string, Record<string, string>> }[])
    for (const [group, keys] of Object.entries(codes)) for (const k of keys) expect(lang.modelRuns[group]![k], `${group}.${k}`).toBeTruthy()
})

describe('openConflictKeys', () => {
  const row = (key: string, resolved: boolean) => ({ key, members: [], reason_codes: [], resolved })
  it('lists the undecided rows of the latest analysis only', () => {
    const latest = { ...entry([]), conflict_rows: [row('mc-1', false), row('mc-2', true)] }
    const older = { ...entry([]), job_id: 'old', is_latest: false, conflict_rows: [row('mc-9', false)] }
    expect(openConflictKeys([older, latest])).toEqual(['mc-1'])
  })
  it('takes the analysis behind the draft when a later one was cancelled', () => {
    const cancelled = { ...entry([]), job_id: 'new', job_status: 'cancelled', is_report_source: false }
    const behind = { ...entry([]), job_id: 'old', is_latest: false, is_report_source: true, conflict_rows: [row('mc-9', false)] }
    expect(openConflictKeys([cancelled, behind])).toEqual(['mc-9'])
    expect(reportSource([cancelled, behind])?.job_id).toBe('old')
  })
  it('nothing to wait on without rows, an older backend, or no analysis', () => {
    expect(openConflictKeys([entry([])])).toEqual([])
    expect(openConflictKeys([])).toEqual([])
    expect(openConflictKeys(undefined)).toEqual([])
  })
})
