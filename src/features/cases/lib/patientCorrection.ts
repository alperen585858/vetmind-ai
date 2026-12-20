/**
 * Correcting a sent case's patient details and history: what may change, and the request
 * that carries only what the vet really changed. The server checks the same rules.
 */
import type { CasePatientInfoPatch } from '../../../shared/api/cases'
import { toBackendSpecies } from '../../../shared/api/cases'
import type { CaseStatus, Patient } from '../../../shared/types'

export type CorrectionForm = Pick<Patient, 'name' | 'species' | 'breed' | 'sex' | 'neutered' | 'age' | 'weight'> & {
  complaint: string
  history: string
  medications: string
}

const DECIDED: ReadonlySet<CaseStatus> = new Set(['onaylandi', 'reddedildi', 'iptal'])

/** Until the specialist decides; after that a clinical note is the way to add something. */
export function canCorrect(status: CaseStatus, immutable: boolean): boolean {
  return !immutable && !DECIDED.has(status)
}

/** The analysis follows the species, so it can only change before one started (no job, no draft). */
export function canChangeSpecies(status: CaseStatus, analysis: { hasDraft: boolean; hasJob: boolean }): boolean {
  return status === 'taslak' && !analysis.hasDraft && !analysis.hasJob
}

const text = (v: string) => v.trim() || null
const num = (v: number) => (Number.isFinite(v) && v > 0 ? v : null)

/** The fields that differ from the saved case, in the server's names; empty when nothing changed. */
export function correctionPatch(saved: CorrectionForm, draft: CorrectionForm): CasePatientInfoPatch {
  const patch: CasePatientInfoPatch = {}
  if (draft.name.trim() !== saved.name.trim()) patch.patient_name = draft.name.trim()
  if (draft.species !== saved.species) patch.species = toBackendSpecies(draft.species)
  if (text(draft.breed) !== text(saved.breed)) patch.breed = text(draft.breed)
  if ((draft.sex || null) !== (saved.sex || null)) patch.sex = draft.sex || null
  if (draft.neutered !== saved.neutered) patch.neutered = draft.neutered
  if (num(draft.age) !== num(saved.age)) patch.patient_age_years = num(draft.age)
  if (num(draft.weight) !== num(saved.weight)) patch.weight_kg = num(draft.weight)
  if (text(draft.complaint) !== text(saved.complaint)) patch.complaint = text(draft.complaint)
  if (text(draft.history) !== text(saved.history)) patch.clinical_history = text(draft.history)
  if (text(draft.medications) !== text(saved.medications)) patch.medications = text(draft.medications)
  return patch
}

/** The form can be saved: something changed, the name is there, no negative numbers. */
export function correctionReady(saved: CorrectionForm, draft: CorrectionForm): boolean {
  return Boolean(draft.name.trim()) && draft.age >= 0 && draft.weight >= 0 && Object.keys(correctionPatch(saved, draft)).length > 0
}
