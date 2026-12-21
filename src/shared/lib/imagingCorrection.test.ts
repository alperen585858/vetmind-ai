import { describe, expect, it } from 'vitest'
import type { BackendCaseRecord } from '../types'
import { imagingClassificationCorrectable } from './imagingCorrection'

const sent = (over: Partial<BackendCaseRecord> = {}): BackendCaseRecord =>
  ({ status: 'awaiting_review', dicom_ingest_id: 'ing-1', study: {}, report_versions: [], ...over }) as unknown as BackendCaseRecord

describe('imagingClassificationCorrectable', () => {
  it('allows a sent imaging case no specialist has started, also after a failed analysis', () => {
    expect(imagingClassificationCorrectable(sent())).toBe(true)
    expect(imagingClassificationCorrectable(sent({ status: 'manual_review' }))).toBe(true)
    expect(imagingClassificationCorrectable(sent({ status: 'failed' }))).toBe(true)
  })
  it('refuses once a specialist started, while analysing, or after the decision', () => {
    expect(imagingClassificationCorrectable(sent({ review_started_at: '2026-12-21T10:00:00Z' }))).toBe(false)
    expect(imagingClassificationCorrectable(sent({ status: 'analyzing' }))).toBe(false)
    expect(imagingClassificationCorrectable(sent({ status: 'approved' }))).toBe(false)
    expect(
      imagingClassificationCorrectable(sent({ report_versions: [{ immutable: true }] } as unknown as Partial<BackendCaseRecord>)),
    ).toBe(false)
  })
  it('refuses a case without images (the document path corrects those)', () => {
    expect(imagingClassificationCorrectable(sent({ dicom_ingest_id: null }))).toBe(false)
  })
})
