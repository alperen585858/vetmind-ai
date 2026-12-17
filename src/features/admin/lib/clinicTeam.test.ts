import { describe, expect, it } from 'vitest'
import type { TeamWorkload } from '../../../shared/api/cases'
import type { BackendManagedUser } from '../../../shared/types'
import { radiologistRows, vetRows } from './clinicTeam'

const summary = (id: string) =>
  ({ case_id: id, patient_name: id, species: 'canine', modality: 'MR', status: 'awaiting_review', created_at: '2026-12-17T10:00:00Z' }) as never
const counts = (total: number, open: number, overdue = 0, due_soon = 0, approved = 0) => ({ total, open, overdue, due_soon, approved })
const staff = (email: string, role: 'expert' | 'vet', active = true, display_name = '') =>
  ({ email, role, active, display_name }) as BackendManagedUser

const TEAM: TeamWorkload = {
  reviewers: [
    { id: 'rad-a@x.test', name: 'Dr A', ...counts(9000, 120, 7, 3, 8800), open_cases: [summary('c1'), summary('c2')] },
    { id: 'rad-gone@x.test', name: null, ...counts(5, 0), open_cases: [] },
  ],
  senders: [
    { email: 'vet-a@x.test', ...counts(6000, 40, 2, 1, 5900), recent: [summary('c3')] },
    { email: 'stranger@x.test', ...counts(3, 1), recent: [] },
  ],
  unassigned_open: 55,
  unassigned_cases: [summary('c4')],
  overdue: 9,
}

describe('radiologistRows', () => {
  it('takes the counts from the server, not from the few cases listed', () => {
    const { rows, unassignedCount, unassigned, overdue } = radiologistRows(TEAM, 'tr', [staff('rad-new@x.test', 'expert', true, 'Dr New')])
    const a = rows.find((r) => r.id === 'rad-a@x.test')!
    expect([a.total, a.open, a.overdue, a.dueSoon, a.approved, a.openCases.length]).toEqual([9000, 120, 7, 3, 8800, 2])
    expect(rows.map((r) => r.id)).toEqual(['rad-a@x.test', 'rad-new@x.test', 'rad-gone@x.test']) // late first, then open, then name
    expect(rows.find((r) => r.id === 'rad-new@x.test')?.total).toBe(0) // staff without cases still listed
    expect(rows.find((r) => r.id === 'rad-gone@x.test')?.name).toBe('rad-gone@x.test')
    expect([unassignedCount, unassigned.length, overdue]).toEqual([55, 1, 9])
  })
  it('gives empty rows before the server answered', () => {
    expect(radiologistRows(null, 'tr')).toEqual({ rows: [], unassigned: [], unassignedCount: 0, overdue: 0 })
  })
})

describe('vetRows', () => {
  it("lists only the clinic's vets when the staff list is known", () => {
    const rows = vetRows(TEAM, [staff('vet-a@x.test', 'vet', true, 'Vet A'), staff('vet-idle@x.test', 'vet')], 'tr')
    expect(rows.map((r) => [r.email, r.name, r.total, r.open])).toEqual([
      ['vet-a@x.test', 'Vet A', 6000, 40],
      ['vet-idle@x.test', 'vet-idle@x.test', 0, 0],
    ])
  })
  it('shows every sender without a staff list', () => {
    expect(vetRows(TEAM, [], 'tr').map((r) => r.email)).toEqual(['vet-a@x.test', 'stranger@x.test'])
  })
})
