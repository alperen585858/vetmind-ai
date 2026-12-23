import { beforeAll, describe, expect, it } from 'vitest'
import { loadTranslations } from '../../../i18n'
import { mergeMarks, quotedSentences, warningMarks } from './warningMarks'

const findings = 'Sol akciğerde 12 mm nodül izlenir. Kalp silüeti olağandır. Sağda efüzyon vardır.'

beforeAll(loadTranslations)

describe('warningMarks', () => {
  it('underlines every sentence an uncited-statement warning quotes', () => {
    const marks = warningMarks(findings, 'bulgular', [
      'Grounding: 2 uncited statement(s) in findings: "Sol akciğerde 12 mm nodül izlenir."; "Sağda efüzyon vardır."',
    ])
    expect(marks.map((m) => findings.slice(m.start, m.end))).toEqual([
      expect.stringContaining('Sol akciğerde 12 mm nodül'),
      expect.stringContaining('Sağda efüzyon'),
    ])
    expect(marks.every((m) => m.tone === 'check')).toBe(true)
  })

  it('marks an overclaim as a conflict', () => {
    const text = 'Bulgular kesinlikle meningiom ile uyumludur.'
    const marks = warningMarks(text, 'degerlendirme', [
      'Grounding: impression contains a certainty statement ("Bulgular kesinlikle meningiom ile uyumludur"); drafts must keep findings hedged.',
    ])
    expect(marks).toHaveLength(1)
    expect(marks[0]!.tone).toBe('conflict')
  })

  it('skips a warning marked wrong, a system note and a sentence that changed', () => {
    const raw = 'Grounding: 1 uncited statement(s) in findings: "Sağda efüzyon vardır."'
    expect(warningMarks(findings, 'bulgular', [raw], new Set([raw]))).toEqual([])
    expect(warningMarks(findings, 'bulgular', ['Report source is MOCK.'])).toEqual([])
    expect(warningMarks('Başka bir metin.', 'bulgular', [raw])).toEqual([])
  })

  it('marks only the section a consistency warning names', () => {
    const raw = 'Consistency: impression says left ("Sol akciğerde 12 mm nodül izlenir") but the cited finding is on the right side.'
    expect(warningMarks(findings, 'bulgular', [raw])).toEqual([])
    expect(warningMarks(findings, 'degerlendirme', [raw])).toHaveLength(1)
  })

  it('reads several quotes and leaves verdict marks in charge where they overlap', () => {
    expect(quotedSentences('in x: "A cümlesi."; "B [F1] cümlesi…"')).toEqual(['A cümlesi', 'B cümlesi'])
    const verdict = { start: 0, end: 10, tone: 'ok' as const, label: 'supported' as const }
    const warn = [
      { start: 5, end: 20, tone: 'check' as const, label: 'unsupported' as const },
      { start: 30, end: 40, tone: 'check' as const, label: 'unsupported' as const },
    ]
    expect(mergeMarks([verdict], warn).map((m) => m.start)).toEqual([0, 30])
  })
})
