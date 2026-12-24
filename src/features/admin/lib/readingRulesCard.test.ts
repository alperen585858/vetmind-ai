import { describe, expect, it } from 'vitest'
import type { ReadingRulesScorecard } from '../../../shared/types'
import { aspectRows, change, languageRows, missKey, percent, reversedMisses, weakGroups } from './readingRulesCard'

const tally = (right: number, sentences: number, reversed = 0, missed = 0, invented = 0) => ({
  sentences, right, reversed, missed, invented,
})

const card = (over: Partial<ReadingRulesScorecard> = {}): ReadingRulesScorecard => ({
  latest: { file: 'reading-rules-2.json', created_at: '2026-12-24T10:00:00Z', label: 'sonra', readings: 200, right: 190, reversed: 0 },
  previous: { file: 'reading-rules-1.json', created_at: '2026-12-24T09:00:00Z', label: 'önce', readings: 200, right: 180, reversed: 4 },
  sentences: 50,
  sentences_all_right: 45,
  aspects: [
    { aspect: 'midline', label_tr: 'Orta hat kayması', tally: tally(48, 50, 0, 2), accuracy: 0.96 },
    { aspect: 'symmetry', label_tr: 'Lateral ventrikül simetrisi', tally: tally(47, 50, 0, 2, 1), accuracy: 0.94 },
    { aspect: 'size', label_tr: 'Ventrikül boyutu', tally: tally(50, 50), accuracy: 1 },
    { aspect: 'wider_side', label_tr: 'Geniş taraf', tally: tally(45, 50, 0, 5), accuracy: 0.9 },
  ],
  groups: [
    { group: 'b', sentences: 10, wrong_sentences: 2, tally: tally(38, 40) },
    { group: 'a', sentences: 10, wrong_sentences: 2, tally: tally(38, 40) },
    { group: 'c', sentences: 10, wrong_sentences: 0, tally: tally(40, 40) },
    { group: 'd', sentences: 10, wrong_sentences: 5, tally: tally(35, 40) },
  ],
  misses: [
    { line: 3, group: 'd', text: 'x', aspect: 'midline', expected: 'kayma yok', got: '-', outcome: 'missed' },
    { line: 9, group: 'd', text: 'y', aspect: 'size', expected: 'normal boyutta', got: 'genişlemiş', outcome: 'reversed' },
  ],
  misses_total: 2,
  languages: [],
  ...over,
})

describe('reading-rules card', () => {
  it('lists the aspects in a fixed order with percentages', () => {
    expect(aspectRows(card()).map((r) => [r.aspect, r.percent])).toEqual([
      ['symmetry', 94], ['size', 100], ['wider_side', 90], ['midline', 96],
    ])
    expect(aspectRows(card({ aspects: [] }))).toEqual([])
  })

  it('compares with the scorecard before it, or says nothing without one', () => {
    expect(change(card())).toEqual({ points: 5, reversedBefore: 4, reversedNow: 0 })
    expect(change(card({ previous: null }))).toBeNull()
  })

  it('shows the weakest groups first, ties by name, none without errors', () => {
    expect(weakGroups(card().groups).map((g) => g.group)).toEqual(['d', 'a', 'b'])
    expect(weakGroups(card().groups, 1).map((g) => g.group)).toEqual(['d'])
  })

  it('picks out reversed readings', () => {
    expect(reversedMisses(card().misses).map((m) => m.line)).toEqual([9])
  })

  it('lists Turkish then English, and nothing for a scorecard of one language', () => {
    const two = card({
      languages: [
        { language: 'en', sentences: 20, sentences_all_right: 19, tally: tally(79, 80, 1) },
        { language: 'tr', sentences: 30, sentences_all_right: 30, tally: tally(120, 120) },
      ],
    })
    expect(languageRows(two).map((l) => [l.language, l.right, l.readings, l.percent, l.reversed])).toEqual([
      ['tr', 120, 120, 100, 0],
      ['en', 79, 80, 98.8, 1],
    ])
    expect(languageRows(card())).toEqual([])
    expect(languageRows(card({ languages: [{ language: 'tr', sentences: 1, sentences_all_right: 1, tally: tally(4, 4) }] }))).toEqual([])
    // a scorecard written before the English set has no language list at all
    expect(languageRows({ ...card(), languages: undefined } as unknown as ReadingRulesScorecard)).toEqual([])
  })

  it('keeps list keys apart when both languages have the same line', () => {
    const tr = { line: 3, group: 'g', text: 'x', aspect: 'midline' as const, expected: '-', got: '-', outcome: 'missed' as const }
    expect(missKey(tr)).toBe('tr-3-midline')
    expect(missKey({ ...tr, language: 'en' })).toBe('en-3-midline')
  })

  it('does not divide by zero', () => {
    expect(percent(0, 0)).toBe(0)
    expect(percent(1, 3)).toBe(33.3)
  })
})

describe('reading labels', () => {
  it('maps each reading the scorecard writes to a screen key', async () => {
    const { readingKey } = await import('./readingRulesCard')
    expect(['simetrik', 'asimetrik', 'normal boyutta', 'genişlemiş', 'sağ daha geniş', 'sol daha geniş', 'kayma yok', 'kayma var', '-'].map(readingKey))
      .toEqual(['simetrik', 'asimetrik', 'normal', 'genis', 'sag', 'sol', 'yok', 'var', 'none'])
    expect(readingKey('başka')).toBeNull()
  })
})
