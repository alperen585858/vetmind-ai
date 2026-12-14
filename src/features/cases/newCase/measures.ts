import type { Patient } from '../../../shared/types'

/** Age and weight are optional, but a negative one is a typo, not a measurement (#286). */
export function measuresValid(patient: Pick<Patient, 'age' | 'weight'>): boolean {
  return !(patient.age < 0) && !(patient.weight < 0)
}
