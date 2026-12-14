import { expect, it } from 'vitest'
import { canReassign } from './ReassignReviewer'

it('offers a radiologist change only on open, saved cases for staff', () => {
  expect(canReassign('clinic_owner', 'uzman_incelemesinde', true)).toBe(true)
  expect(canReassign('admin', 'revizyon', true)).toBe(true)
  expect(canReassign('clinic_owner', 'onaylandi', true)).toBe(false)
  expect(canReassign('clinic_owner', 'iptal', true)).toBe(false)
  expect(canReassign('owner', 'uzman_incelemesinde', true)).toBe(false)
  expect(canReassign('vet', 'uzman_incelemesinde', false)).toBe(false)
})

it('lets a radiologist hand on only their own or an unassigned case', () => {
  const s = 'uzman_incelemesinde'
  expect(canReassign('expert', s, true, { assignedTo: 'Expert@demo.local', me: 'expert@demo.local' })).toBe(true)
  expect(canReassign('expert', s, true, { assignedTo: null, me: 'expert@demo.local' })).toBe(true)
  expect(canReassign('expert', s, true, { assignedTo: 'other@demo.local', me: 'expert@demo.local' })).toBe(false)
  expect(canReassign('vet', s, true, { assignedTo: 'other@demo.local', me: 'vet@demo.local' })).toBe(true)
})
