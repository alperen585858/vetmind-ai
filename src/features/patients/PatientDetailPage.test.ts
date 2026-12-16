import { describe, expect, it } from 'vitest'
import { ageYears } from './PatientDetailPage'
import { stripCitations } from '../../shared/lib/patientLib'

describe('patient record page helpers', () => {
  it('works out whole years from the birth date', () => {
    const now = new Date(2026, 11, 7)
    expect(ageYears('2020-12-07', now)).toBe(6)
    expect(ageYears('2020-12-08', now)).toBe(5)
    expect(ageYears('2027-01-01', now)).toBeNull()
    expect(ageYears('', now)).toBeNull()
    expect(ageYears('07.12.2020', now)).toBeNull()
  })

  it('drops finding citations from report previews', () => {
    expect(stripCitations('sinyal artışı [F4], disk dejenerasyonu [F1] ve distansiyon [F2, F3] izlenmektedir.')).toBe(
      'sinyal artışı, disk dejenerasyonu ve distansiyon izlenmektedir.',
    )
    expect(stripCitations('Normal.')).toBe('Normal.')
  })
})
