import { describe, expect, test } from 'vitest'
import type { BackendDraftReport, ReportSections } from '../../../shared/types'
import { aiOriginalSections } from '../../../shared/api/reports'
import { approvalChecks, canAutosave, needsAcknowledgement, sameReportText } from './approvalChecks'

const AI = { technique: 'İki yönlü toraks grafisi.', findings: 'Kalp silueti normal.', impression: 'Belirgin bulgu yok.', recommendations: 'Kontrol önerilmez.' }

const draft = (ai_sections: Record<string, string> | undefined) =>
  ({ ai_sections, technique: { text: 'x' }, findings: { text: 'x' }, impression: { text: 'x' }, recommendations: { text: 'x' } }) as unknown as BackendDraftReport

const sections = (over: Partial<ReportSections> = {}): ReportSections => ({
  klinikOzet: AI.technique,
  bulgular: AI.findings,
  degerlendirme: AI.impression,
  ayiriciTanilar: '1. Bir şey',
  oneriler: AI.recommendations,
  ...over,
})

test('an untouched AI draft is flagged, spacing and line breaks aside', () => {
  const text = sections({ bulgular: '  Kalp   silueti\nnormal. ' })
  expect(approvalChecks({ text, draft: draft(AI), imagesAvailable: true, imagesShown: 3 })).toEqual({ aiUnchanged: true, noImageViewed: false })
})

test('one edited word is enough to count as reviewed text', () => {
  const text = sections({ degerlendirme: 'Hafif kardiyomegali.' })
  expect(approvalChecks({ text, draft: draft(AI), imagesAvailable: true, imagesShown: 1 }).aiUnchanged).toBe(false)
})

test('a manually started report has no AI text to compare with', () => {
  expect(aiOriginalSections(draft({}))).toBeNull()
  expect(aiOriginalSections(draft(undefined))).toBeNull()
  expect(approvalChecks({ text: sections(), draft: draft({}), imagesAvailable: false, imagesShown: 0 }).aiUnchanged).toBe(false)
})

test('no image shown is flagged only when the case has images', () => {
  expect(approvalChecks({ text: sections(), draft: null, imagesAvailable: true, imagesShown: 0 }).noImageViewed).toBe(true)
  expect(approvalChecks({ text: sections(), draft: null, imagesAvailable: false, imagesShown: 0 }).noImageViewed).toBe(false)
})

test('either finding asks the specialist to confirm', () => {
  expect(needsAcknowledgement({ aiUnchanged: false, noImageViewed: false })).toBe(false)
  expect(needsAcknowledgement({ aiUnchanged: true, noImageViewed: false })).toBe(true)
  expect(needsAcknowledgement({ aiUnchanged: false, noImageViewed: true })).toBe(true)
})

test('differentials are not compared: they are not saved with the draft', () => {
  expect(sameReportText(sections({ ayiriciTanilar: 'a' }), sections({ ayiriciTanilar: 'b' }))).toBe(true)
})

describe('autosave', () => {
  const base = { caseKey: 'case-1', status: 'uzman_incelemesinde' as const, immutable: false, sections: sections() }

  test('a case under review saves by itself', () => {
    expect(canAutosave(base)).toBe(true)
  })

  test('approved, rejected or cancelled cases and immutable reports never do', () => {
    for (const status of ['onaylandi', 'reddedildi', 'iptal'] as const) expect(canAutosave({ ...base, status })).toBe(false)
    expect(canAutosave({ ...base, immutable: true })).toBe(false)
    expect(canAutosave({ ...base, status: undefined })).toBe(false)
  })

  test('the text sent with a reject is not saved again; a new edit after a failed reject is', () => {
    const rejectedWith = sections()
    expect(canAutosave({ ...base, rejectedWith })).toBe(false)
    expect(canAutosave({ ...base, rejectedWith, sections: sections({ bulgular: 'Yeni cümle.' }) })).toBe(true)
  })

  test('a case that is not on the server, or no text, is never sent', () => {
    expect(canAutosave({ ...base, caseKey: 'demo-7' })).toBe(false)
    expect(canAutosave({ ...base, sections: undefined })).toBe(false)
  })
})
