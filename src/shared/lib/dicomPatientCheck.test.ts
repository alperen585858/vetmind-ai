import { describe, expect, it } from 'vitest'
import { asFile, syntheticDicom } from './__fixtures__/syntheticDicom'
import { buildDicomFramePreviews } from './dicomPreview'
import {
  checkPatientMatch,
  hasPatientWarning,
  isAnonymousName,
  namesMatch,
  normalizeName,
  speciesFromDicom,
} from './dicomPatientCheck'

const dog = (name: string) => ({ name, species: 'Köpek' as const })

describe('normalizeName', () => {
  it('folds Turkish letters and case', () => {
    expect(normalizeName('FINDIK')).toBe('findik')
    expect(normalizeName('Fındık')).toBe('findik')
    expect(normalizeName('Şeker  Çiçek')).toBe('seker cicek')
    expect(normalizeName('İzmir')).toBe('izmir')
  })
})

describe('namesMatch', () => {
  it('matches the animal part of Owner^Animal', () => {
    expect(namesMatch('Fındık', 'YILMAZ^FINDIK')).toBe(true)
    expect(namesMatch('Fındık Yılmaz', 'FINDIK')).toBe(true)
  })
  it('does not match a different animal', () => {
    expect(namesMatch('Fındık', 'DEMIR^KARABAS')).toBe(false)
  })
})

describe('isAnonymousName', () => {
  it.each([undefined, '', '^^', 'ANONYMOUS', 'Anonymized', 'unknown', '123456', 'XXX'])('treats %s as no name', (n) => {
    expect(isAnonymousName(n)).toBe(true)
  })
  it('keeps real names', () => {
    expect(isAnonymousName('YILMAZ^FINDIK')).toBe(false)
  })
})

describe('speciesFromDicom', () => {
  it.each([
    ['Canine', 'Köpek'],
    ['Canis familiaris', 'Köpek'],
    ['DOG', 'Köpek'],
    ['Feline', 'Kedi'],
    ['Felis catus', 'Kedi'],
    ['Equine', null],
    [undefined, null],
  ])('%s → %s', (raw, expected) => {
    expect(speciesFromDicom(raw)).toBe(expected)
  })
})

describe('checkPatientMatch', () => {
  it('stays quiet when name and species agree', () => {
    const check = checkPatientMatch(dog('Fındık'), [
      { patientName: 'YILMAZ^FINDIK', patientSpecies: 'Canine' },
      { patientName: 'FINDIK', patientSpecies: 'Canine' },
    ])
    expect(check.multiplePatients).toBe(false)
    expect(hasPatientWarning(check)).toBe(false)
  })

  it('stays quiet for anonymised studies', () => {
    expect(hasPatientWarning(checkPatientMatch(dog('Fındık'), [{ patientName: 'ANONYMOUS' }, {}]))).toBe(false)
  })

  it('flags a different animal', () => {
    const check = checkPatientMatch(dog('Fındık'), [{ patientName: 'DEMIR^KARABAS' }])
    expect(check.nameMismatch).toBe(true)
    expect(check.dicomNames).toEqual(['DEMIR KARABAS'])
  })

  it('flags files from more than one patient', () => {
    const check = checkPatientMatch(dog('Fındık'), [{ patientName: 'YILMAZ^FINDIK' }, { patientName: 'DEMIR^KARABAS' }])
    expect(check.multiplePatients).toBe(true)
    expect(check.nameMismatch).toBe(false)
  })

  it('flags a species mismatch only when both sides are known', () => {
    expect(checkPatientMatch(dog('Fındık'), [{ patientSpecies: 'Feline' }]).speciesMismatch).toBe(true)
    expect(checkPatientMatch({ name: 'Fındık', species: 'Diğer' }, [{ patientSpecies: 'Feline' }]).speciesMismatch).toBe(false)
    // Files disagree among themselves: no single species to compare.
    expect(checkPatientMatch(dog('Fındık'), [{ patientSpecies: 'Feline' }, { patientSpecies: 'Canine' }]).speciesMismatch).toBe(false)
  })

  it('warns when the files themselves mix dog and cat', () => {
    const mixed = checkPatientMatch(dog('Fındık'), [{ patientSpecies: 'Canine' }, { patientSpecies: 'Feline' }])
    expect(mixed.mixedSpecies).toBe(true)
    expect(mixed.dicomSpecies).toBeNull()
    expect(hasPatientWarning(mixed)).toBe(true)
    // Also when the form species is unknown, and independent of file order.
    const other = checkPatientMatch({ name: 'Fındık', species: 'Diğer' }, [{ patientSpecies: 'Feline' }, { patientSpecies: 'Canis familiaris' }])
    expect(other.mixedSpecies).toBe(true)
  })

  it('does not call missing or unreadable species tags mixed', () => {
    const check = checkPatientMatch(dog('Fındık'), [{ patientSpecies: 'Canine' }, {}, { patientSpecies: 'Equine' }])
    expect(check.mixedSpecies).toBe(false)
    expect(check.dicomSpecies).toBe('Köpek')
  })

  it('says nothing before the patient name is filled in', () => {
    expect(checkPatientMatch(dog(''), [{ patientName: 'DEMIR^KARABAS' }]).nameMismatch).toBe(false)
  })
})

describe('patient tags in viewer frames', () => {
  it('reads Patient Name and Species Description from the file', async () => {
    const [frame] = await buildDicomFramePreviews(
      asFile(syntheticDicom({ rows: 1, cols: 2, samples: [0, 1], patientName: 'DEMIR^KARABAS', patientSpecies: 'Canine' })),
    )
    expect(frame!.patientName).toBe('DEMIR^KARABAS')
    expect(frame!.patientSpecies).toBe('Canine')
    expect(checkPatientMatch(dog('Fındık'), [frame!]).nameMismatch).toBe(true)
  })
})


describe('different animals with a shared owner', () => {
  it.each([
    ['YILMAZ^FINDIK', 'YILMAZ^PAMUK'],
    ['Fındık Yılmaz', 'Pamuk Yılmaz'],
    ['Yılmaz', 'YILMAZ^FINDIK'],
    ['YILMAZ^', 'YILMAZ^FINDIK'],
    ['YILMAZ^MINI PAMUK', 'YILMAZ^PAMUK'],
  ])('does not equate %s and %s', (a, b) => {
    expect(namesMatch(a, b)).toBe(false)
    expect(namesMatch(b, a)).toBe(false)
  })

  it.each([
    ['Fındık', 'YILMAZ^FINDIK'],
    ['Fındık Yılmaz', 'YILMAZ^FINDIK'],
    ['Fındık', 'DEMIR^FINDIK'],
    ['Şeker Çiçek', 'SEKER CICEK'],
    ['A', 'YILMAZ^A'],
    ['Fındık', 'YILMAZ^FINDIK=other representation'],
  ])('retains compatible names %s and %s', (a, b) => {
    expect(namesMatch(a, b)).toBe(true)
    expect(namesMatch(b, a)).toBe(true)
  })

  it('warns for two animals belonging to the same owner', () => {
    const check = checkPatientMatch(dog('Fındık'), [
      { patientName: 'YILMAZ^FINDIK' }, { patientName: 'YILMAZ^PAMUK' },
    ])
    expect(check.multiplePatients).toBe(true)
    expect(check.nameMismatch).toBe(false)
    expect(check.dicomNames).toEqual(['YILMAZ FINDIK', 'YILMAZ PAMUK'])
    expect(hasPatientWarning(check)).toBe(true)
  })
})


describe('patient grouping is independent of file order', () => {
  const names = ['YILMAZ', 'YILMAZ FINDIK', 'YILMAZ PAMUK']
  it.each([
    names, [names[1], names[0], names[2]], [names[2], names[1], names[0]],
  ])('does not let a short alias merge %s / %s / %s', (...ordered) => {
    expect(checkPatientMatch(dog('Fındık'), ordered.map((patientName) => ({ patientName }))).multiplePatients).toBe(true)
  })

  it('ignores repeated slices and anonymous names', () => {
    const frames = Array.from({ length: 200 }, () => ({ patientName: 'YILMAZ^FINDIK' }))
    frames.push({ patientName: 'ANONYMOUS' }, { patientName: 'FINDIK' })
    expect(hasPatientWarning(checkPatientMatch(dog('Fındık'), frames))).toBe(false)
  })

  it('detects the shared-owner regression from decoded DICOM bytes', async () => {
    const frames = (await Promise.all(['YILMAZ^FINDIK', 'YILMAZ^PAMUK'].map((patientName) =>
      buildDicomFramePreviews(asFile(syntheticDicom({ rows: 1, cols: 1, samples: [1], patientName }))),
    ))).flat()
    expect(checkPatientMatch(dog('Fındık'), frames).multiplePatients).toBe(true)
  })
})
