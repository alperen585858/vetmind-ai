import { describe, expect, it } from 'vitest'
import type { BackendCaseModelRuns, BackendModelDecision } from '../../../shared/types'
import { conflictRequest, currentDecisions, findingThread, outdatedConflictDecisions, pressedConflictButton } from './modelDecisions'

const d = (over: Partial<BackendModelDecision>): BackendModelDecision => ({
  decision_id: 'd', thread_id: 't', case_id: 'c', job_id: 'j', kind: 'finding', runs: [], verdict: 'correct', note: '',
  withdrawn: false, reviewer_id: 'r1', created_at: '2026-12-04T10:00:00Z', mine: true, ...over,
})

describe('currentDecisions', () => {
  it('keeps the latest per reviewer and thread', () => {
    const out = currentDecisions([d({ decision_id: '1' }), d({ decision_id: '2', verdict: 'incorrect' }), d({ decision_id: '3', reviewer_id: 'r2', mine: false })])
    expect(out.map((x) => x.decision_id)).toEqual(['2', '3'])
  })
  it('drops a withdrawn decision but not an earlier one of another reviewer', () => {
    const out = currentDecisions([d({ decision_id: '1' }), d({ decision_id: '2', reviewer_id: 'r2' }), d({ decision_id: '3', withdrawn: true })])
    expect(out.map((x) => x.decision_id)).toEqual(['2'])
  })
  it('a decision made again after withdrawing counts', () => {
    expect(currentDecisions([d({ withdrawn: true }), d({ decision_id: '2' })])).toHaveLength(1)
  })
})

it('thread id matches the backend form', () => expect(findingThread('run-1', 2)).toBe('run-1#2'))

describe('conflict decision buttons', () => {
  const mine = (over: Partial<BackendModelDecision>): BackendModelDecision => ({
    decision_id: 'd', thread_id: 'j/mc-1', case_id: 'c', job_id: 'j', kind: 'conflict', runs: [], note: '',
    withdrawn: false, reviewer_id: 'r', created_at: '2026-12-22T10:00:00Z', mine: true, ...over,
  })
  it('a model button names that model; the others send no model', () => {
    expect(conflictRequest('mc-1', 'model:mri-a', null, 'sol')).toEqual(
      { kind: 'conflict', conflict_key: 'mc-1', conflict_choice: 'model', right_model_id: 'mri-a', note: 'sol' })
    expect(conflictRequest('mc-1', 'none', null, '')).toEqual({ kind: 'conflict', conflict_key: 'mc-1', conflict_choice: 'none', note: '' })
    expect(conflictRequest('mc-1', 'cannot_tell', 'none', '')).toMatchObject({ conflict_choice: 'cannot_tell' })
  })
  it('pressing the pressed button takes the decision back', () => {
    expect(conflictRequest('mc-1', 'model:mri-a', 'model:mri-a', 'x')).toEqual({ kind: 'conflict', conflict_key: 'mc-1', withdraw: true })
  })
  it('the pressed button follows the current decision', () => {
    expect(pressedConflictButton(undefined)).toBeNull()
    expect(pressedConflictButton(mine({ conflict_choice: 'model', right_model_id: 'mri-b' }))).toBe('model:mri-b')
    expect(pressedConflictButton(mine({ conflict_choice: 'cannot_tell' }))).toBe('cannot_tell')
  })
})

describe('outdated conflict decisions', () => {
  const dec = (id: string, key: string, over: Partial<BackendModelDecision> = {}): BackendModelDecision => ({
    decision_id: id, thread_id: `j/${key}`, case_id: 'c', job_id: 'j', kind: 'conflict', runs: [], note: '',
    withdrawn: false, reviewer_id: 'r', created_at: '2026-12-22T10:00:00Z', mine: true, conflict_key: key,
    conflict_choice: 'none', ...over,
  })
  const entry = (keys: string[] | undefined): BackendCaseModelRuns => ({
    job_id: 'j', job_status: 'completed', is_latest: true, runs: [], conflicts: [],
    conflict_rows: keys?.map((key) => ({ key, members: [], reason_codes: [], resolved: false })),
  })
  it('a decision whose key is no longer a row is outdated; a live one is not', () => {
    const out = outdatedConflictDecisions(entry(['mc-live']), [dec('1', 'mc-live'), dec('2', 'mc-gone')])
    expect(out.map((d) => d.decision_id)).toEqual(['2'])
  })
  it('withdrawn, other analyses and older backends give nothing', () => {
    expect(outdatedConflictDecisions(entry([]), [dec('1', 'mc-gone'), dec('2', 'mc-gone', { withdrawn: true })])).toEqual([])
    expect(outdatedConflictDecisions(entry([]), [dec('3', 'mc-x', { job_id: 'other', thread_id: 'other/mc-x' })])).toEqual([])
    expect(outdatedConflictDecisions(entry(undefined), [dec('4', 'mc-gone')])).toEqual([])
  })
})
