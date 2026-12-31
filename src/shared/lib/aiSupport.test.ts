import { describe, expect, it } from 'vitest'
import type { AiModules } from '../api/aiModules'
import { aiSupport } from './aiSupport'

const scope: AiModules = {
  limited: true,
  modules: [{ module_id: 'feline-brain-mr', species: 'feline', region: 'BRAIN', modality: 'MR' }],
}
const cat = { species: 'feline', region: 'BRAIN', modality: 'MR' }

describe('aiSupport', () => {
  it('supports the open module only', () => {
    expect(aiSupport(scope, cat)).toBe('supported')
    expect(aiSupport(scope, { ...cat, species: 'canine' })).toBe('unsupported')
    expect(aiSupport(scope, { ...cat, region: 'THORACOLUMBAR' })).toBe('unsupported')
    expect(aiSupport(scope, { ...cat, modality: 'CT' })).toBe('unsupported')
  })
  it('waits for a missing field unless another one decides', () => {
    expect(aiSupport(scope, { ...cat, region: '' })).toBe('undecided')
    expect(aiSupport(scope, { species: 'canine', region: '', modality: '' })).toBe('unsupported')
  })
  it('says nothing without a limit or before the list arrives', () => {
    expect(aiSupport({ limited: false, modules: [] }, cat)).toBeNull()
    expect(aiSupport(null, cat)).toBeNull()
  })
})
