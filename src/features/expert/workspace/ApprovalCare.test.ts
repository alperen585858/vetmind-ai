import { describe, expect, it } from 'vitest'
import { EMPTY_APPROVAL_CARE, withRecheck } from './ApprovalCare'

describe('withRecheck', () => {
  const recheck = { weeks: 4, sentence: ' 4 hafta sonra kontrol grafisi önerilir. ' }

  it('takes the interval and the report sentence as the reason', () => {
    expect(withRecheck(EMPTY_APPROVAL_CARE, recheck)).toEqual({
      ...EMPTY_APPROVAL_CARE,
      followUpWeeks: 4,
      followUpReason: '4 hafta sonra kontrol grafisi önerilir.',
    })
  })

  it('keeps a reason the specialist already wrote', () => {
    const care = { ...EMPTY_APPROVAL_CARE, followUpReason: 'Kendi notum' }
    expect(withRecheck(care, recheck).followUpReason).toBe('Kendi notum')
  })

  it('cuts the sentence to the field limit', () => {
    expect(withRecheck(EMPTY_APPROVAL_CARE, { weeks: 2, sentence: 'x'.repeat(400) }).followUpReason).toHaveLength(300)
  })
})
