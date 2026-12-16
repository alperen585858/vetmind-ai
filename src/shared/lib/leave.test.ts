import { describe, expect, it } from 'vitest'
import { currentLeave, localDay } from './leave'

describe('leave', () => {
  it('lasts through its last day and then is over', () => {
    const today = localDay(new Date(2026, 0, 5, 23, 50))
    expect(today).toBe('2026-01-05')
    expect(currentLeave('2026-01-05', today)).toBe('2026-01-05')
    expect(currentLeave('2026-01-04', today)).toBeNull()
    expect(currentLeave(null, today)).toBeNull()
  })
})
