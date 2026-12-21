import { beforeAll, describe, expect, it } from 'vitest'
import { createTranslator, loadLocale } from '../../../i18n'
import { finalLookText, noteKey } from './FinalLook'

beforeAll(() => loadLocale('en'))

const base = { section: 'impression' as const, sentence: 's' }

describe('finalLookText', () => {
  it('names both sides in the language of the screen', () => {
    const note = { ...base, kind: 'side' as const, said: 'left', expected: 'right' }
    expect(finalLookText(note, createTranslator('tr'))).toBe('Sonuçta sol yazıyor, bulgularda yalnızca sağ geçiyor.')
    expect(finalLookText(note, createTranslator('en'))).toBe('The conclusion says left, the findings mention only right.')
  })

  it.each(['tr', 'en'] as const)('has words for every kind and code (%s)', (lang) => {
    const t = createTranslator(lang)
    const all = [
      finalLookText({ ...base, kind: 'species', expected: 'dog' }, t),
      finalLookText({ ...base, kind: 'species', expected: 'cat' }, t),
      finalLookText({ ...base, kind: 'sex', expected: 'female' }, t),
      finalLookText({ ...base, kind: 'sex', expected: 'male' }, t),
      finalLookText({ ...base, kind: 'level', said: 'L4-L5', expected: 'T12-T13' }, t),
      finalLookText({ ...base, kind: 'size', said: '21 mm', expected: '12 mm' }, t),
    ]
    for (const text of all) expect(text).not.toMatch(/finalLook|\{|undefined/)
    expect(all[4]).toContain('L4-L5')
    expect(all[5]).toContain('12 mm')
  })
})

describe('noteKey', () => {
  it('is the same note only for the same kind, section and sentence', () => {
    const note = { kind: 'side' as const, section: 'impression' as const, sentence: 'Sol frontal lobda kitle.' }
    expect(noteKey({ ...note, sentence: '  Sol frontal\n lobda kitle. ' })).toBe(noteKey(note))
    expect(noteKey({ ...note, sentence: 'Sağ frontal lobda kitle.' })).not.toBe(noteKey(note))
    expect(noteKey({ ...note, kind: 'level' })).not.toBe(noteKey(note))
  })
})
