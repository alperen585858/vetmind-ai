import { describe, expect, test } from 'vitest'
import { canChangeSpecies, canCorrect, correctionPatch, correctionReady, type CorrectionForm } from './patientCorrection'

const saved: CorrectionForm = {
  name: 'Pax', species: 'Köpek', breed: 'Golden', sex: 'Erkek', neutered: null, age: 5, weight: 30,
  complaint: 'Topallık', history: 'Öykü', medications: '',
}

describe('patient correction', () => {
  test('only before the specialist decides; species only before any analysis', () => {
    expect(canCorrect('uzman_incelemesinde', false)).toBe(true)
    expect(canCorrect('revizyon', false)).toBe(true)
    for (const s of ['onaylandi', 'reddedildi', 'iptal'] as const) expect(canCorrect(s, false)).toBe(false)
    expect(canCorrect('uzman_incelemesinde', true)).toBe(false)
    const none = { hasDraft: false, hasJob: false }
    expect(canChangeSpecies('taslak', none)).toBe(true)
    expect(canChangeSpecies('taslak', { ...none, hasDraft: true })).toBe(false)
    expect(canChangeSpecies('taslak', { ...none, hasJob: true })).toBe(false)
    expect(canChangeSpecies('uzman_incelemesinde', none)).toBe(false)
  })

  test('the request carries only what changed, in the server names, blanks as null', () => {
    expect(correctionPatch(saved, { ...saved })).toEqual({})
    expect(correctionPatch(saved, { ...saved, name: ' Pax ', breed: 'Golden ' })).toEqual({})
    expect(
      correctionPatch(saved, { ...saved, name: 'Paxie', species: 'Kedi', breed: '', age: 0, weight: 4.5, medications: 'İlaç' }),
    ).toEqual({ patient_name: 'Paxie', species: 'feline', breed: null, patient_age_years: null, weight_kg: 4.5, medications: 'İlaç' })
    expect(correctionPatch(saved, { ...saved, sex: '', neutered: true, history: '  ' })).toEqual({ sex: null, neutered: true, clinical_history: null })
  })

  test('saving needs a change, a name and no negative numbers', () => {
    expect(correctionReady(saved, saved)).toBe(false)
    expect(correctionReady(saved, { ...saved, breed: 'Kangal' })).toBe(true)
    expect(correctionReady(saved, { ...saved, name: ' ' })).toBe(false)
    expect(correctionReady(saved, { ...saved, weight: -1 })).toBe(false)
  })
})
