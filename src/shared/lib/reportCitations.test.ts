import { describe, expect, it } from 'vitest'
import { checkSummary, findingForAlias, locateSentence, sentenceMarks, splitCitations } from './reportCitations'
import { buildSliceMarks, nextMarkedIndex } from './sliceMarks'
import type { BackendFindings, BackendSentenceVerdict } from '../types'

describe('splitCitations', () => {
  it('splits marker groups out of the text', () => {
    expect(splitCitations('Ödem olası [F1, S2]. Kitle [F3].')).toEqual([
      { kind: 'text', text: 'Ödem olası ' },
      { kind: 'cite', raw: '[F1, S2]', aliases: ['F1', 'S2'] },
      { kind: 'text', text: '. Kitle ' },
      { kind: 'cite', raw: '[F3]', aliases: ['F3'] },
      { kind: 'text', text: '.' },
    ])
  })

  it('leaves other brackets alone', () => {
    expect(splitCitations('[HASTA] ve [not]')).toEqual([{ kind: 'text', text: '[HASTA] ve [not]' }])
  })
})

const findings = {
  findings: [
    { finding_id: 'a', evidence_references: [{ evidence_id: 'e1', description: '', sop_instance_uid: 's1' }] },
    {
      finding_id: 'b',
      evidence_references: [
        { evidence_id: 'e2', description: '', sop_instance_uid: 's3', review_status: 'accepted' },
        { evidence_id: 'e3', description: '', sop_instance_uid: 's4', review_status: 'rejected' },
        { evidence_id: 'e4', description: '', sop_instance_uid: 's5', origin: 'vet_manual' },
      ],
    },
  ],
} as unknown as BackendFindings

describe('findingForAlias', () => {
  it('uses the citation map first, list order otherwise', () => {
    expect(findingForAlias('F1', findings, { F1: 'b' })?.finding_id).toBe('b')
    expect(findingForAlias('F2', findings, null)?.finding_id).toBe('b')
    expect(findingForAlias('S1', findings, null)).toBeNull()
    expect(findingForAlias('F9', findings, null)).toBeNull()
  })
})

describe('sentence check', () => {
  const text = 'Sol lobda kitle   izlenmektedir [F1].\nÖdem olası [F2].'
  const verdicts: BackendSentenceVerdict[] = [
    { section: 'findings', sentence: 'Sol lobda kitle izlenmektedir [F1].', citations: ['F1'], label: 'supported' },
    { section: 'findings', sentence: 'Ödem olası [F2].', citations: ['F2'], label: 'contradicted', note: 'Kanıtta ödem yok' },
    { section: 'impression', sentence: 'Silinmiş bir cümle [F1].', citations: ['F1'], label: 'unsupported' },
  ]

  it('finds sentences despite extra spaces', () => {
    const at = locateSentence(text, 'Sol lobda kitle izlenmektedir [F1].')!
    expect(text.slice(at.start, at.end)).toBe('Sol lobda kitle   izlenmektedir [F1].')
  })

  it('matches a sentence whose marker the checker glued on', () => {
    const at = locateSentence('Belirgin kitle etkisi izlenmektedir. [F1]', 'Belirgin kitle etkisi izlenmektedir [F1]')
    expect(at).not.toBeNull()
  })

  it('marks sentences with plain tones and skips rewritten ones', () => {
    const marks = sentenceMarks(text, verdicts)
    expect(marks.map((m) => m.tone)).toEqual(['ok', 'conflict'])
    expect(marks[1]!.note).toBe('Kanıtta ödem yok')
    expect(checkSummary({ bulgular: text, degerlendirme: 'Yeni metin.' }, verdicts)).toEqual({
      total: 2,
      ok: 1,
      check: 0,
      conflict: 1,
    })
  })
})

describe('slice marks', () => {
  it('keeps marks on slices, drops rejected ones, tones by state', () => {
    expect(buildSliceMarks(findings).map((m) => [m.sop, m.label, m.tone])).toEqual([
      ['s1', 'F1', 'ai'],
      ['s3', 'F2', 'done'],
      ['s5', 'F2', 'vet'],
    ])
  })

  it('jumps to the next and previous marked slice, wrapping around', () => {
    const sops = ['s0', 's1', 's2', 's3']
    const marked = new Set(['s1', 's3'])
    expect(nextMarkedIndex(sops, 1, marked, 1)).toBe(3)
    expect(nextMarkedIndex(sops, 3, marked, 1)).toBe(1)
    expect(nextMarkedIndex(sops, 1, marked, -1)).toBe(3)
    expect(nextMarkedIndex(sops, 0, new Set(), 1)).toBeNull()
  })
})
