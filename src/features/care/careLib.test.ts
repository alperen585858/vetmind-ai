import { describe, expect, it } from 'vitest'
import { createTranslator } from '../../i18n'
import type { CareFollowUpItem } from '../../shared/api/care'
import { approvalCarePayload, approvalCareReady, EMPTY_APPROVAL_CARE } from '../expert/workspace/ApprovalCare'
import { criticalOpen, daysUntil, dueLabel, followUpOpen, followUpStudyPath, splitFollowUps } from './careLib'

const item = (case_id: string, due_date: string, state: CareFollowUpItem['state']): CareFollowUpItem => ({
  case_id,
  patient_name: 'Pax',
  species: 'canine',
  modality: 'XRAY' as CareFollowUpItem['modality'],
  anatomical_region: 'THORAX' as CareFollowUpItem['anatomical_region'],
  due_date,
  weeks: 4,
  set_by: 'expert@demo.local',
  state,
  days_left: 0,
})

describe('care helpers', () => {
  it('counts whole days to the due date', () => {
    const today = new Date(2026, 11, 7, 23, 30)
    expect(daysUntil('2026-12-07', today)).toBe(0)
    expect(daysUntil('2026-12-10', today)).toBe(3)
    expect(daysUntil('2026-12-01', today)).toBe(-6)
  })

  it('labels due dates in plain words', () => {
    const t = createTranslator('tr')
    expect(dueLabel(-3, t)).toBe('3 gün geçti')
    expect(dueLabel(0, t)).toBe('Bugün')
    expect(dueLabel(5, t)).toBe('5 gün kaldı')
  })

  it('knows what is still open', () => {
    expect(criticalOpen({ note: 'x', flagged_by: 'e', flagged_at: '2026-12-07T10:00:00Z' })).toBe(true)
    expect(criticalOpen({ note: 'x', flagged_by: 'e', flagged_at: 'z', acknowledged_at: '2026-12-07T11:00:00Z' })).toBe(false)
    expect(criticalOpen(undefined)).toBe(false)
    expect(followUpOpen({ due_date: '2027-01-01', weeks: 4, set_by: 'e', set_at: 'z' })).toBe(true)
    expect(followUpOpen({ due_date: '2027-01-01', weeks: 4, set_by: 'e', set_at: 'z', dismissed_at: 'z' })).toBe(false)
  })

  it('puts due follow-ups before planned ones, earliest first', () => {
    const { due, later } = splitFollowUps([
      item('c3', '2027-02-01', 'scheduled'),
      item('c2', '2026-12-09', 'due_soon'),
      item('c1', '2026-12-01', 'overdue'),
    ])
    expect(due.map((i) => i.case_id)).toEqual(['c1', 'c2'])
    expect(later.map((i) => i.case_id)).toEqual(['c3'])
  })

  it('starts the follow-up study from the same patient record', () => {
    expect(followUpStudyPath('pat-1 2')).toBe('/vakalar/yeni?hasta=pat-1%202')
    expect(followUpStudyPath(null)).toBe('/vakalar/yeni')
  })
})

describe('approval care payload', () => {
  it('sends nothing when nothing was chosen', () => {
    expect(approvalCarePayload(EMPTY_APPROVAL_CARE)).toEqual({})
    expect(approvalCareReady(EMPTY_APPROVAL_CARE)).toBe(true)
  })

  it('needs a note for a critical finding and trims what it sends', () => {
    const care = { ...EMPTY_APPROVAL_CARE, critical: true, criticalNote: '  ' }
    expect(approvalCareReady(care)).toBe(false)
    expect(approvalCarePayload(care)).toEqual({})
    const ready = { critical: true, criticalNote: ' Pnömotoraks ', followUpWeeks: 4, followUpReason: '  ' }
    expect(approvalCareReady(ready)).toBe(true)
    expect(approvalCarePayload(ready)).toEqual({ critical_note: 'Pnömotoraks', follow_up_weeks: 4 })
  })

  it('drops the note when the box was unticked again', () => {
    expect(approvalCarePayload({ ...EMPTY_APPROVAL_CARE, critical: false, criticalNote: 'eski metin' })).toEqual({})
  })
})
