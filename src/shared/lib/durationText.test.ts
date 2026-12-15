import { describe, expect, it } from 'vitest'
import { durationText } from './durationText'

describe('durationText', () => {
  it('returns null when the model did not run', () => {
    expect(durationText(null)).toBeNull()
    expect(durationText(undefined)).toBeNull()
  })

  it('shows durations under one second in ms', () => {
    expect(durationText(0)).toBe('0 ms')
    expect(durationText(999)).toBe('999 ms')
  })

  it('shows one second and longer in s with one decimal', () => {
    expect(durationText(1000)).toBe('1.0 s')
    expect(durationText(12340)).toBe('12.3 s')
  })
})
