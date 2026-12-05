import { describe, expect, it } from 'vitest'
import type { BackendPatient } from '../../shared/types'
import { matchingPatientId, patientIdentityMatches } from './patientIdentity'

const record = { patient_id: 'existing', name: 'Fındık Yılmaz', species: 'canine' } as BackendPatient

describe('registered patient identity', () => {
  it('accepts case, Turkish accent and whitespace differences without creating another patient', () => {
    expect(matchingPatientId({ name: ' FINDIK   YILMAZ ', species: 'Köpek' }, record)).toBe('existing')
  })
  it.each([
    { name: 'Pamuk Yılmaz', species: 'Köpek' as const },
    { name: 'Fındık Yılmaz', species: 'Kedi' as const },
    { name: 'Yılmaz', species: 'Köpek' as const },
    { name: '', species: 'Köpek' as const },
  ])('blocks an unresolved identity: %j', (form) => {
    expect(patientIdentityMatches(form, record)).toBe(false)
    expect(() => matchingPatientId(form, record)).toThrow('Resolve')
  })
  it('allows reverting the form to the selected identity', () => {
    expect(patientIdentityMatches({ name: 'Pamuk', species: 'Kedi' }, record)).toBe(false)
    expect(patientIdentityMatches({ name: record.name, species: 'Köpek' }, record)).toBe(true)
  })
})
