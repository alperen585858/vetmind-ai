import { describe, expect, it } from 'vitest'
import { manualReviewText } from './manualReviewText'

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}: ${params.reasons}` : key)

describe('manualReviewText', () => {
  it('names each reason once and keeps the general text without one', () => {
    expect(manualReviewText(undefined, t)).toBe('cases.detail.manualReviewDefault')
    expect(manualReviewText(['DENIED_CONSENT_UNVERIFIED', 'SOMETHING_NEW', 'INPUT_UNSUITABLE'], t)).toBe(
      'cases.detail.notRead: cases.detail.notReadReason.DENIED_CONSENT_UNVERIFIED, cases.detail.notReadReason.INPUT_UNSUITABLE',
    )
  })
})
