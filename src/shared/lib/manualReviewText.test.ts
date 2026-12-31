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
  it('says plainly that the AI does not support the study, and names a tag that disagrees', () => {
    expect(manualReviewText(['OUTSIDE_AI_MODULE'], t)).toBe('aiModules.unsupported')
    expect(manualReviewText(['TAG_SPECIES_MISMATCH'], t)).toBe('cases.detail.notRead: cases.detail.notReadReason.TAG_SPECIES_MISMATCH')
  })
})
