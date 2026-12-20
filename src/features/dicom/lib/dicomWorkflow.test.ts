import { describe, expect, it } from 'vitest'
import {
  classificationState,
  deriveSelectionPhase,
  validatePatientForm,
} from './dicomWorkflow'

describe('dicomWorkflow', () => {
  it('derives selection phases deterministically', () => {
    expect(
      deriveSelectionPhase({
        fileCount: 0,
        validating: false,
        uploading: false,
        previewReady: false,
        previewBlocked: false,
        confirmed: false,
      }),
    ).toBe('EMPTY')
    expect(
      deriveSelectionPhase({
        fileCount: 2,
        validating: true,
        uploading: false,
        previewReady: false,
        previewBlocked: false,
        confirmed: false,
      }),
    ).toBe('VALIDATING')
    expect(
      deriveSelectionPhase({
        fileCount: 2,
        validating: false,
        uploading: false,
        previewReady: true,
        previewBlocked: false,
        confirmed: false,
      }),
    ).toBe('READY_FOR_CONFIRMATION')
  })

  it('names the classification confirmation state', () => {
    expect(
      classificationState({ needsConfirmation: true, blocked: false }),
    ).toBe('needsConfirmation')
    expect(classificationState({ classificationConfirmed: true })).toBe(
      'confirmed',
    )
    expect(classificationState({ blocked: true })).toBe('blocked')
  })

  it('validates the patient form', () => {
    expect(validatePatientForm({ patientName: 'Pax', species: 'Köpek', consent: true })).toEqual({})
    expect(validatePatientForm({ patientName: ' ', species: '', consent: false })).toEqual({
      patientName: 'nameRequired',
      species: 'speciesRequired',
      consent: 'consentRequired',
    })
  })
})
