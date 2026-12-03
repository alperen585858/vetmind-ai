import { describe, expect, it } from 'vitest'
import type { BackendModelDecision } from '../../../shared/types'
import { currentDecisions, findingThread } from './modelDecisions'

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
