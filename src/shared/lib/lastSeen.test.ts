import { describe, expect, it } from 'vitest'
import { lastSeen } from './lastSeen'

const now = Date.parse('2026-12-01T12:00:00Z')

describe('lastSeen', () => {
  it('returns null when never signed in', () => {
    expect(lastSeen(null, 'en-US', now)).toBeNull()
    expect(lastSeen('nope', 'en-US', now)).toBeNull()
  })

  it('says how long ago in plain words', () => {
    expect(lastSeen('2026-12-01T10:00:00Z', 'en-US', now)).toEqual({ text: '2 hours ago', inactive: false })
    expect(lastSeen('2026-11-28T12:00:00Z', 'en-US', now)?.text).toBe('3 days ago')
    expect(lastSeen('2026-12-01T10:00:00Z', 'tr-TR', now)?.text).toBe('2 saat önce')
  })

  it('flags accounts not used for 30 days or more', () => {
    expect(lastSeen('2026-11-02T12:00:00Z', 'en-US', now)?.inactive).toBe(false)
    expect(lastSeen('2026-10-31T12:00:00Z', 'en-US', now)?.inactive).toBe(true)
  })
})
