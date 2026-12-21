/**
 * Whether the clinic may still correct a sent imaging case's modality or region
 * (mirrors classification_correctable in backend/app/services/imaging_correction.py).
 * The server checks the same rule; this only decides whether the screen offers it.
 */
import type { BackendCaseRecord } from '../types'

const CORRECTABLE = new Set(['awaiting_review', 'manual_review', 'failed'])

export function imagingClassificationCorrectable(r: BackendCaseRecord): boolean {
  const imaging = Boolean(
    r.dicom_ingest_id || r.dicom_study || r.study?.dicom_available || r.attachment_refs?.some((a) => a.kind === 'dicom'),
  )
  const approvedVersion = (r.report_versions ?? []).some((v) => 'immutable' in v && Boolean(v.immutable))
  return (
    imaging &&
    CORRECTABLE.has(r.status) &&
    !r.review_started_at &&
    !r.draft_report?.immutable &&
    !approvedVersion
  )
}
