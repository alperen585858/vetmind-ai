import { describe, expect, it } from 'vitest'
import { regressionState } from './regressionState'

const total = (points: number) => ({ cases: points, points, both_met: points, both_failed: 0, fixed: 0, regressed: 0 })

describe('regressionState', () => {
  it('says worse even when only lost answers caused it', () => {
    expect(regressionState({ regression: true, total: total(0) })).toBe('worse')
  })
  it('does not call an empty comparison steady', () => {
    expect(regressionState({ regression: false, total: total(0) })).toBe('nothing')
    expect(regressionState({ regression: false, total: total(3) })).toBe('steady')
  })
})
