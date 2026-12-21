/**
 * DICOM workspace workflow phases (no payment).
 *
 * Ingest-level (frontend / DicomIngestionRecord):
 *   EMPTY → SELECTING → VALIDATING → UPLOADING → UPLOADED → READY_FOR_CONFIRMATION
 *
 * After confirm creates a CaseRecord (classification_confirmed=True):
 *   CONFIRMED → QUEUED → PROCESSING → AWAITING_REVIEW | COMPLETED | FAILED
 *
 * Note: CaseLifecycleStatus.AWAITING_CLASSIFICATION_CONFIRMATION is reserved but unused.
 * Classification confirmation happens on the ingest record before a case exists.
 */

export type DicomWorkspacePhase =
  | 'EMPTY'
  | 'SELECTING'
  | 'VALIDATING'
  | 'UPLOADING'
  | 'UPLOADED'
  | 'READY_FOR_CONFIRMATION'
  | 'CONFIRMED'
  | 'QUEUED'
  | 'PROCESSING'
  | 'AWAITING_REVIEW'
  | 'COMPLETED'
  | 'FAILED'

export function deriveSelectionPhase(input: {
  fileCount: number
  validating: boolean
  uploading: boolean
  previewReady: boolean
  previewBlocked: boolean
  confirmed: boolean
}): DicomWorkspacePhase {
  if (input.confirmed) return 'CONFIRMED'
  if (input.uploading) return 'UPLOADING'
  if (input.validating) return 'VALIDATING'
  if (input.previewBlocked) return 'FAILED'
  if (input.previewReady) return 'READY_FOR_CONFIRMATION'
  if (input.fileCount > 0) return 'UPLOADED'
  return 'EMPTY'
}

export type PatientFormInput = {
  patientName: string
  species: string
  consent: boolean
}

/** Names of the texts under ``dicomUpload.error``. */
export type PatientFormErrors = {
  patientName?: 'nameRequired' | 'nameTooLong'
  species?: 'speciesRequired'
  consent?: 'consentRequired'
}

export function validatePatientForm(input: PatientFormInput): PatientFormErrors {
  const errors: PatientFormErrors = {}
  const name = input.patientName.trim()
  if (!name) errors.patientName = 'nameRequired'
  else if (name.length > 120) errors.patientName = 'nameTooLong'
  if (!input.species) errors.species = 'speciesRequired'
  if (!input.consent) {
    errors.consent = 'consentRequired'
  }
  return errors
}

/**
 * Classification confirmation state for UI: the name of a text under ``dicomUpload.classificationState``.
 * Ingest confirmation is separate from case lifecycle enums.
 */
export function classificationState(input: {
  ingestAccepted?: boolean
  classificationConfirmed?: boolean
  needsConfirmation?: boolean
  blocked?: boolean
}): 'blocked' | 'confirmed' | 'needsConfirmation' | 'pending' {
  if (input.blocked) return 'blocked'
  if (input.classificationConfirmed || input.ingestAccepted) return 'confirmed'
  if (input.needsConfirmation) return 'needsConfirmation'
  return 'pending'
}
