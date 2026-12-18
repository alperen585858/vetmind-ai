import { describe, expect, it } from 'vitest'
import { ageWeightLabel, sexNeuteredLabel } from './patientLabels'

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

describe('ageWeightLabel', () => {
  const texts: Record<string, string> = { 'cases.detail.ageWeight': '{age} yaş · {weight} kg', 'cases.detail.ageOnly': '{age} yaş', 'cases.detail.weightOnly': '{weight} kg' }
  const tr = ((key: string, vars: Record<string, unknown>) => texts[key]!.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name]))) as never

  it('names only what was recorded', () => {
    expect(ageWeightLabel(4, 12, tr)).toBe('4 yaş · 12 kg')
    expect(ageWeightLabel(4, undefined, tr)).toBe('4 yaş')
    expect(ageWeightLabel(0, 12, tr)).toBe('12 kg')
    expect(ageWeightLabel(undefined, undefined, tr)).toBe('—')
  })
})
