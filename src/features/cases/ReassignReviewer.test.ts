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
