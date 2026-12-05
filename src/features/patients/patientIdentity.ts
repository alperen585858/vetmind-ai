import type { BackendPatient, Patient } from '../../shared/types'
import { foldName, fromBackendSpecies } from './patientLib'

type Identity = Pick<Patient, 'name' | 'species'>

/** Registered identity requires the full folded name; DICOM's advisory aliases do not apply. */
export function patientIdentityMatches(form: Identity, record: BackendPatient): boolean {
  const name = foldName(form.name)
  return Boolean(name) && name === foldName(record.name) && form.species === fromBackendSpecies(record.species)
}

/** Guard the actual handoff as well as the visible submit button. */
export function matchingPatientId(form: Identity, record: BackendPatient): string {
  if (!patientIdentityMatches(form, record)) throw new Error('Resolve the selected patient identity before submitting.')
  return record.patient_id
}
