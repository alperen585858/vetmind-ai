import { describe, expect, it } from 'vitest'
import { localDay, wholePercents } from './vetDashboardStats'

describe('localDay', () => {
  it('reads a server day in the local calendar', () => {
    const d = localDay('2026-12-14')
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 14])
  })
})

describe('wholePercents', () => {
  it('always adds up to 100', () => {
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33])
    expect(wholePercents([5, 3, 3]).reduce((a, b) => a + b, 0)).toBe(100)
    expect(wholePercents([5, 3, 3])).toEqual([46, 27, 27])
  })
  it('handles an empty set', () => {
    expect(wholePercents([0, 0])).toEqual([0, 0])
  })
})
