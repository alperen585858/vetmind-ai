import { describe, expect, it } from 'vitest'
import { locateQuote, proposeFix, warningSection } from './warningFix'
import type { ReportSections } from '../types'

const sections = (bulgular: string, degerlendirme = ''): ReportSections =>
  ({ klinikOzet: '', bulgular, degerlendirme, ayiriciTanilar: '', oneriler: '' }) as ReportSections

describe('proposeFix', () => {
  it('swaps the side words of the flagged sentence only', () => {
    const s = sections('Sağ frontal lobda kitle izlenmektedir [F1]. Sağ kulak olağan.')
    const raw =
      'Consistency: findings says right ("Sağ frontal lobda kitle izlenmektedir [F1].") but the cited finding is on the left side — verify on the images.'
    const fix = proposeFix(raw, s)
    expect(fix?.key).toBe('bulgular')
    expect(fix?.next.bulgular).toBe('Sol frontal lobda kitle izlenmektedir [F1]. Sağ kulak olağan.')
  })

  it('keeps suffixes when swapping (sağında → solunda)', () => {
    const s = sections('', 'Kitlenin sağında ödem olası [F1].')
    const raw = 'Consistency: impression says right ("Kitlenin sağında ödem olası [F1].") but the cited finding is on the left side.'
    expect(proposeFix(raw, s)?.next.degerlendirme).toBe('Kitlenin solunda ödem olası [F1].')
  })

  it('works on a quote cut short with "…"', () => {
    const long = 'Sağ frontal konvekside geniş tabanlı, kontrast tutan ekstra-aksiyel kitle ve çevresinde ödem izlenmektedir [F1].'
    const raw = `Consistency: findings says right ("${long.slice(0, 60)}…") but the cited finding is on the left side.`
    expect(proposeFix(raw, sections(long))?.next.bulgular.startsWith('Sol frontal')).toBe(true)
  })

  it('replaces a level when the findings give exactly one', () => {
    const s = sections('L4–L5 düzeyinde disk ekstrüzyonu [F1].')
    const one = 'Consistency: findings names level L4–L5 ("L4–L5 düzeyinde disk ekstrüzyonu [F1].") that no finding reports (findings: T13-L1) — verify.'
    const two = 'Consistency: findings names level L4–L5 ("L4–L5 düzeyinde disk ekstrüzyonu [F1].") that no finding reports (findings: T13-L1, L2-L3) — verify.'
    expect(proposeFix(one, s)?.next.bulgular).toBe('T13-L1 düzeyinde disk ekstrüzyonu [F1].')
    expect(proposeFix(two, s)).toBeNull()
  })

  it('gives the patient the sex in the case record, not the tooth', () => {
    const s = sections('Kastre erkek köpekte dişi kırığı ve sol frontal kitle izlenmektedir [F1].')
    const raw =
      'Consistency: findings gives another sex ("Kastre erkek köpekte dişi kırığı ve sol frontal kitle izlenmektedir [F1].") but the case record says female.'
    expect(proposeFix(raw, s)?.next.bulgular).toBe('Kastre dişi köpekte dişi kırığı ve sol frontal kitle izlenmektedir [F1].')
    const male = sections('Dişi kedide kitle [F1].')
    const raw2 = 'Consistency: findings gives another sex ("Dişi kedide kitle [F1].") but the case record says male.'
    expect(proposeFix(raw2, male)?.next.bulgular).toBe('Erkek kedide kitle [F1].')
  })

  it('offers nothing once the text is fixed, or for other warnings', () => {
    const raw = 'Consistency: findings says right ("Sağ lobda kitle [F1].") but the cited finding is on the left side.'
    expect(proposeFix(raw, sections('Sol lobda kitle [F1].'))).toBeNull()
    expect(proposeFix('Grounding: 1 uncited statement(s) in findings: "x".', sections('x'))).toBeNull()
  })
})

describe('the same sentence in several sections (#219)', () => {
  const both = 'Sağ frontal lobda kitle izlenmektedir [F1].'
  const impression = `Consistency: impression says right ("${both}") but the cited finding is on the left side.`
  const findings = `Consistency: findings says right ("${both}") but the cited finding is on the left side.`

  it('fixes the section the warning is about and leaves the other untouched', () => {
    const s = sections(both, both)
    const fix = proposeFix(impression, s)
    expect(fix?.key).toBe('degerlendirme')
    expect(fix?.next.degerlendirme).toBe('Sol frontal lobda kitle izlenmektedir [F1].')
    expect(fix?.next.bulgular).toBe(both)
    expect(proposeFix(findings, s)?.key).toBe('bulgular')
    expect(proposeFix(findings, s)?.next.degerlendirme).toBe(both)
  })

  it('offers no fix when the sentence is repeated inside the named section', () => {
    expect(proposeFix(impression, sections('', `${both} Ödem. ${both}`))).toBeNull()
  })

  it('offers no fix when the sentence is not in the named section any more', () => {
    expect(proposeFix(impression, sections(both, 'Başka bir cümle.'))).toBeNull()
  })

  it('without a known section, fixes only an unambiguous sentence', () => {
    const raw = `Consistency: technique says right ("${both}") but the cited finding is on the left side.`
    expect(proposeFix(raw, sections(both, both))).toBeNull()
    expect(proposeFix(raw, sections(both))?.key).toBe('bulgular')
  })
})

describe('locateQuote', () => {
  it('searches only the named section', () => {
    const s = sections('A frontal lobda kitle izlenmektedir.', 'A frontal lobda kitle izlenmektedir.')
    expect(locateQuote(s, 'A frontal lobda kitle izlenmektedir.', { key: 'degerlendirme' })?.key).toBe('degerlendirme')
    expect(locateQuote(s, 'A frontal lobda kitle izlenmektedir.')?.key).toBe('bulgular')
    expect(locateQuote(s, 'A frontal lobda kitle izlenmektedir.', { unique: true })).toBeNull()
  })

  it('reads the section from the warning text', () => {
    expect(warningSection('Consistency: impression says right ("x") but …')).toBe('degerlendirme')
    expect(warningSection('Consistency: findings names level L1 ("x") that …')).toBe('bulgular')
    expect(warningSection('Consistency: technique says right ("x")')).toBeNull()
    expect(warningSection('Grounding: 1 uncited statement(s)')).toBeNull()
  })
})
