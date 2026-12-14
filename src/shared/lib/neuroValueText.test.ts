import { expect, it } from 'vitest'
import { neuroValueText } from './neuroValueText'

it('shows exam values in English without changing the stored Turkish value (#44)', () => {
  expect(neuroValueText('Ataksi', 'en')).toBe('Ataxia')
  expect(neuroValueText('Bulgu var', 'en')).toBe('Abnormal')
  expect(neuroValueText('Ataksi', 'tr')).toBe('Ataksi')
  expect(neuroValueText('Bilinmeyen', 'en')).toBe('Bilinmeyen')
})
