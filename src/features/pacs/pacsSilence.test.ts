import { expect, it } from 'vitest'
import { silentDays } from './pacsSilence'

const now = Date.parse('2026-12-16T12:00:00Z')

it.each([
  ['2026-12-16T11:00:00Z', null],
  ['2026-12-09T12:00:01Z', null],
  ['2026-12-09T12:00:00Z', 7],
  ['2026-11-16T12:00:00Z', 30],
  ['2026-12-20T12:00:00Z', null],
  ['not a date', null],
  [null, null],
  [undefined, null],
])('last heard from at %s: %s', (last, days) => {
  expect(silentDays(last, now)).toBe(days)
})
