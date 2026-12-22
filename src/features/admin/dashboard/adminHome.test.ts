import { describe, expect, it } from 'vitest'
import type { BackendHealth } from '../../../shared/api'
import type { CaseListCounts } from '../../../shared/api/cases'
import type { BackendRadiologistPayoutLedger } from '../../../shared/types'
import { adminSteps, adminTodos, dayPart, weekTotals } from './adminHome'

const counts = (by_status: Record<string, number>, overdue = 0) => ({ by_status, overdue }) as CaseListCounts
const ledger = (unpaid: number[]) =>
  ({
    total_unpaid_cases: unpaid.reduce((a, b) => a + b, 0),
    total_amount_owed: unpaid.reduce((a, b) => a + b * 40, 0),
    radiologists: unpaid.map((unpaid_cases) => ({ unpaid_cases })),
  }) as BackendRadiologistPayoutLedger
const health = (fell_back: boolean) => ({ status: 'ok', rag_embedding: { fell_back } }) as BackendHealth

describe('adminSteps', () => {
  it('puts every case in one place and leaves cancelled drafts out', () => {
    expect(
      adminSteps(counts({ created: 3, analyzing: 2, awaiting_review: 4, revision_requested: 1, manual_review: 1, approved: 5, failed: 2, rejected: 1, cancelled: 9 })),
    ).toEqual({ preparing: 5, review: 6, approved: 5, problem: 3 })
  })
})

describe('adminTodos', () => {
  it('lists late reports first and says how many radiologists are owed', () => {
    const todos = adminTodos(counts({ failed: 6, rejected: 1 }, 10), ledger([8, 0, 2]), health(true))
    expect(todos.map((x) => [x.kind, x.count])).toEqual([['overdue', 10], ['failed', 6], ['payout', 10], ['search', 1]])
    expect(todos[2]).toMatchObject({ amount: 400, people: 2 })
  })
  it('is empty when nothing waits, and when nothing loaded', () => {
    expect(adminTodos(counts({ approved: 2 }), ledger([0]), health(false))).toEqual([])
    expect(adminTodos(null, null, null)).toEqual([])
  })
})

it('weekTotals adds up the days', () => {
  expect(weekTotals([{ created: 2, approved: 1 }, { created: 3, approved: 0 }])).toEqual({ created: 5, approved: 1 })
})

it('dayPart does not say good morning at one at night', () => {
  expect([1, 5, 11, 12, 18, 23].map(dayPart)).toEqual(['night', 'morning', 'morning', 'day', 'evening', 'evening'])
})
