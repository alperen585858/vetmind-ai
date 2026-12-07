import { describe, expect, it } from 'vitest'
import type { ReportPhrase } from '../../../shared/api'
import { appendPhrase, phrasesForSection } from './ReportPhrases'

const p = (phrase_id: string, title: string, section: ReportPhrase['section'], text = 'metin'): ReportPhrase => ({
  phrase_id,
  title,
  text,
  section,
})

describe('report phrases', () => {
  it('adds a phrase on its own line, or as the whole text of an empty section', () => {
    expect(appendPhrase('', '  Normal toraks. ')).toBe('Normal toraks.')
    expect(appendPhrase('   \n', 'Normal toraks.')).toBe('Normal toraks.')
    expect(appendPhrase('Kalp normal.\n\n', 'Akciğer alanları temiz.')).toBe('Kalp normal.\nAkciğer alanları temiz.')
  })

  it("offers the section's own phrases first, then general ones, never other sections'", () => {
    const all = [p('g', 'Genel', null), p('b', 'Bulgu', 'bulgular'), p('o', 'Öneri', 'oneriler')]
    expect(phrasesForSection(all, 'bulgular').map((x) => x.phrase_id)).toEqual(['b', 'g'])
    expect(phrasesForSection(all, 'oneriler').map((x) => x.phrase_id)).toEqual(['o', 'g'])
  })

  it('searches title and text, Turkish case-insensitively', () => {
    const all = [p('a', 'İNTERVERTEBRAL', null), p('b', 'Kontrol', null, 'Işık ile kontrol')]
    expect(phrasesForSection(all, 'bulgular', 'interv').map((x) => x.phrase_id)).toEqual(['a'])
    expect(phrasesForSection(all, 'bulgular', 'ışık').map((x) => x.phrase_id)).toEqual(['b'])
  })
})
