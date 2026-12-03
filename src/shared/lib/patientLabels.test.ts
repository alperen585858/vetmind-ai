import { describe, expect, it } from 'vitest'
import { sexNeuteredLabel } from './patientLabels'

const t = ((key: string) => ({ 'patient.male': 'Erkek', 'patient.female': 'Dişi', 'patient.neutered': 'kısır', 'patient.intact': 'kısır değil' })[key] ?? key) as never

describe('sexNeuteredLabel', () => {
  it('joins the recorded parts', () => {
    expect(sexNeuteredLabel('Erkek', false, t)).toBe('Erkek, kısır değil')
    expect(sexNeuteredLabel('Dişi', true, t)).toBe('Dişi, kısır')
  })

  it('never fills in what was not recorded', () => {
    expect(sexNeuteredLabel('', null, t)).toBe('')
    expect(sexNeuteredLabel('Dişi', null, t)).toBe('Dişi')
    expect(sexNeuteredLabel(undefined, true, t)).toBe('kısır')
  })
})
