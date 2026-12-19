import { describe, expect, test } from 'vitest'
import type { Patient } from '../types'
import { ageInYears, fillPatientFromDicom, patientFromDicom, personFullName, splitPersonName, weightKg } from './dicomPatientFill'

const EMPTY: Patient = { name: '', species: 'Köpek', breed: '', sex: '', neutered: null, age: 0, weight: 0, ownerName: '', ownerPhone: '' }
const none = new Set<keyof Patient>()

describe('reading the files', () => {
  test('Owner^Animal gives the animal and the owner, each word capitalised', () => {
    expect(splitPersonName('YILMAZ^FINDIK')).toEqual({ animal: 'Findik', owner: 'Yilmaz' })
    expect(splitPersonName('pamuk')).toEqual({ animal: 'Pamuk', owner: '' })
    expect(personFullName('YILMAZ^AYSE')).toBe('Ayse Yilmaz')
  })

  test('age and weight in the units the form uses, implausible values dropped', () => {
    expect(ageInYears('007Y')).toBe(7)
    expect(ageInYears('018M')).toBe(1.5)
    expect(ageInYears('000Y')).toBeNull()
    expect(ageInYears('seven')).toBeNull()
    expect(weightKg('12.5')).toBe(12.5)
    expect(weightKg('0')).toBeNull()
    expect(weightKg('900')).toBeNull()
  })

  test('every stated detail of an agreeing study is taken', () => {
    const header = {
      patientName: 'YILMAZ^PAMUK',
      patientSpecies: 'Felis catus',
      patientSex: 'F',
      patientAge: '004Y',
      patientWeight: '4.2',
      patientNeutered: 'ALTERED',
      patientBreed: 'BRITISH SHORTHAIR',
      responsiblePerson: 'YILMAZ^AYSE',
    }
    expect(patientFromDicom([header, { ...header }])).toEqual({
      name: 'Pamuk',
      ownerName: 'Ayse Yilmaz',
      species: 'Kedi',
      breed: 'British Shorthair',
      sex: 'Dişi',
      neutered: true,
      age: 4,
      weight: 4.2,
    })
  })

  test('files that disagree, or anonymised names, give nothing for that field', () => {
    const found = patientFromDicom([
      { patientName: 'A^FINDIK', patientSpecies: 'Canine', patientSex: 'M' },
      { patientName: 'B^PAMUK', patientSpecies: 'Feline', patientSex: 'M' },
      { patientName: 'ANONYMOUS' },
    ])
    expect(found).toEqual({ sex: 'Erkek' })
    expect(patientFromDicom([{ patientName: 'ANONYMIZED' }, { patientName: '^^' }])).toEqual({})
  })
})

describe('filling the form', () => {
  const found = { name: 'Pamuk', species: 'Kedi' as const, breed: 'Tekir', sex: 'Dişi' as const, age: 3 }

  test('empty fields are filled and listed; species only while it is still open', () => {
    const open = fillPatientFromDicom(EMPTY, found, { touched: none, speciesOpen: true, empty: EMPTY })
    expect(open.patient).toMatchObject({ name: 'Pamuk', species: 'Kedi', breed: 'Tekir', sex: 'Dişi', age: 3 })
    expect(open.filled).toEqual(found)
    const later = fillPatientFromDicom(EMPTY, found, { touched: none, speciesOpen: false, empty: EMPTY })
    expect(later.patient.species).toBe('Köpek')
    expect(later.filled).not.toHaveProperty('species')
  })

  test('nothing the vet typed or chose is replaced', () => {
    const typed = { ...EMPTY, name: 'Boncuk', breed: '' }
    const result = fillPatientFromDicom(typed, found, { touched: new Set<keyof Patient>(['name', 'breed', 'species']), speciesOpen: true, empty: EMPTY })
    expect(result.patient.name).toBe('Boncuk')
    expect(result.patient.breed).toBe('')
    expect(result.patient.species).toBe('Köpek')
    expect(result.filled).toEqual({ sex: 'Dişi', age: 3 })
  })

  test('filling again with the same files changes nothing and returns the same object', () => {
    const once = fillPatientFromDicom(EMPTY, found, { touched: none, speciesOpen: true, empty: EMPTY })
    const twice = fillPatientFromDicom(once.patient, found, { touched: none, speciesOpen: true, previous: once.filled, empty: EMPTY })
    expect(twice.filled).toEqual(found)
    expect(twice.retracted).toEqual([])
    expect(twice.patient).toBe(once.patient)
  })

  test('files of another animal added later take back what the first files filled, not what the vet typed', () => {
    const once = fillPatientFromDicom(EMPTY, found, { touched: none, speciesOpen: true, empty: EMPTY })
    // The vet corrected the breed by hand after the fill.
    const edited = { ...once.patient, breed: 'Van' }
    const touched = new Set<keyof Patient>(['breed'])
    // The whole set now disagrees on name and species (two animals); sex and age still agree.
    const mixed = { sex: 'Dişi' as const, age: 3 }
    const after = fillPatientFromDicom(edited, mixed, { touched, speciesOpen: true, previous: once.filled, empty: EMPTY })
    expect(after.patient).toMatchObject({ name: '', species: 'Köpek', breed: 'Van', sex: 'Dişi', age: 3 })
    expect(after.retracted).toEqual(['name', 'species'])
    expect(after.filled).toEqual(mixed)
  })
})
