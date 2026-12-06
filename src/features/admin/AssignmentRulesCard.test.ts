import { expect, it } from 'vitest'
import { radiologistsFor } from './AssignmentRulesCard'

const people = [
  { email: 'a@x', clinic_id: 'clinic-a', open_cases: 2 },
  { email: 'b@x', clinic_id: 'clinic-b', open_cases: 0 },
]

it('offers only that clinic’s radiologists for a clinic rule', () => {
  expect(radiologistsFor(people, 'clinic-a').map((p) => p.email)).toEqual(['a@x'])
  expect(radiologistsFor(people, null).map((p) => p.email)).toEqual(['a@x', 'b@x'])
})
