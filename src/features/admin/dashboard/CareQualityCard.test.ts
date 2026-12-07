import { describe, expect, it } from 'vitest'
import type { ClinicCareQuality } from '../../../shared/api'
import { careQualityEmpty, followUpCompliance } from './CareQualityCard'

const base: ClinicCareQuality = {
  critical_30d: 0,
  critical_open: 0,
  critical_ack_median_minutes: null,
  follow_ups_open: 0,
  follow_ups_overdue: 0,
  follow_ups_due_90d: 0,
  follow_ups_done_90d: 0,
  follow_ups_dismissed_90d: 0,
}

describe('care quality card', () => {
  it('hides itself until the clinic has something to measure', () => {
    expect(careQualityEmpty(base)).toBe(true)
    expect(careQualityEmpty({ ...base, follow_ups_open: 1 })).toBe(false)
    expect(careQualityEmpty({ ...base, critical_30d: 1 })).toBe(false)
  })

  it('computes follow-up compliance only over follow-ups that fell due', () => {
    expect(followUpCompliance(base)).toBeNull()
    expect(followUpCompliance({ ...base, follow_ups_due_90d: 4, follow_ups_done_90d: 3 })).toBe(0.75)
  })
})
