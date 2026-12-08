import { expect, it } from 'vitest'
import { backfillWorthShowing } from './PatientBackfillCard'

const empty = { applied: false, patients: 0, cases: 0, planned: [], ambiguous: [], existing: [] }

it('shows the card only when there is something to create or to link by hand', () => {
  expect(backfillWorthShowing(null)).toBe(false)
  expect(backfillWorthShowing(empty)).toBe(false)
  expect(backfillWorthShowing({ ...empty, patients: 2, cases: 3 })).toBe(true)
  expect(backfillWorthShowing({ ...empty, ambiguous: [{ name: 'Karabaş', species: 'canine', cases: 2, breeds: ['golden', 'kangal'] }] })).toBe(true)
})
