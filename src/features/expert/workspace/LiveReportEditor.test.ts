import { describe, expect, it } from 'vitest'
import { sameSections } from './LiveReportEditor'

const base = { klinikOzet: 'Öykü', bulgular: 'Bulgu.', degerlendirme: 'Yorum.', ayiriciTanilar: '', oneriler: 'Kontrol.' }

describe('sameSections', () => {
  it('is true when only the ends differ in spaces, so "back to AI" is not offered', () => {
    expect(sameSections(base, { ...base, bulgular: ' Bulgu.  ' })).toBe(true)
  })

  it('is false once the specialist changed any section', () => {
    expect(sameSections(base, { ...base, degerlendirme: 'Başka yorum.' })).toBe(false)
  })
})
