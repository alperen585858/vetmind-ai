import { expect, test } from 'vitest'
import type { BackendCaseSummary } from '../../../shared/types'
import { afterApproval, waitingInOrder, worklistNeighbours } from './nextCase'

const row = (case_id: string, priority: string, review_due_at: string, status = 'awaiting_review') =>
  ({
    case_id, priority, review_due_at, status,
    patient_name: case_id, species: 'dog', modality: 'MRI', anatomical_region: 'brain', created_at: '2026-12-01T08:00:00Z',
  }) as unknown as BackendCaseSummary

const rows = [
  row('case-done', 'stat', '2026-12-01T09:00:00Z', 'approved'),
  row('case-later', 'normal', '2026-12-05T09:00:00Z'),
  row('case-sooner', 'normal', '2026-12-04T09:00:00Z'),
  row('case-urgent', 'urgent', '2026-12-06T09:00:00Z'),
]

test('only waiting cases, urgent first, then the least time left', () => {
  expect(waitingInOrder(rows).map((r) => r.case_id)).toEqual(['case-urgent', 'case-sooner', 'case-later'])
})

test('previous and next follow that order; a finished case leads to the first one', () => {
  expect(worklistNeighbours(rows, 'case-sooner')).toMatchObject({ prev: { case_id: 'case-urgent' }, next: { case_id: 'case-later' } })
  expect(worklistNeighbours(rows, 'case-later').next).toBeNull()
  expect(worklistNeighbours(rows, 'case-done')).toMatchObject({ prev: null, next: { case_id: 'case-urgent' } })
})

test('after an approval the approved case is never offered again', () => {
  expect(afterApproval(rows, 'case-urgent')).toMatchObject({ next: { case_id: 'case-sooner' }, waiting: 2 })
  expect(afterApproval([rows[0], rows[1]], 'case-later')).toEqual({ next: null, waiting: 0 })
})
