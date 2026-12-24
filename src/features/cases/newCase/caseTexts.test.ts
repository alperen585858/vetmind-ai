import { beforeAll, expect, it } from 'vitest'
import { createTranslator, loadLocale, loadTranslations } from '../../../i18n'
import en from '../../../i18n/en.json'
import tr from '../../../i18n/tr.json'
import { SAMPLE_FORM } from '../../../shared/demo/clinic'
import { buildCaseTimeline } from '../../../shared/lib/caseTimeline'
import { manualReviewText } from '../../../shared/lib/manualReviewText'
import { EMPTY_CLINICAL, EMPTY_NEURO, EMPTY_PATIENT, PIPELINE_OPTIONS } from './constants'
import { sampleForm, type SampleKind } from './sampleForms'
import { type BuiltAssessment, buildStructuredHistory, buildSubmittedCase, completionMessages, failedAssessment } from './submittedCase'

// #44: what the new case page writes itself follows the language; the Turkish words stay the same.
const TURKISH = /[çğışöüÇĞİŞÖÜ]/
const trT = createTranslator('tr')
const enT = createTranslator('en')
const built = { imaging: {}, ai: {}, draft: {} } as unknown as BuiltAssessment

beforeAll(async () => {
  await Promise.all([loadTranslations(), loadLocale('en')])
})

it.each<SampleKind>(['document', 'brain', 'cervical', 'brainCt', 'thorax'])('the %s sample follows the language', (kind) => {
  const { patient, clinical } = sampleForm(kind, 'en')
  expect([patient.breed, clinical.complaint, clinical.history, clinical.medications].join()).not.toMatch(TURKISH)
  expect(sampleForm(kind, 'tr').clinical.complaint).toMatch(TURKISH)
  // The exam and the stored choices do not depend on the language.
  expect(sampleForm(kind, 'en').neuro).toEqual(sampleForm(kind, 'tr').neuro)
  expect(clinical.onset).toBe('Akut')
})

it('keeps the Turkish document sample as it was', () => {
  expect(sampleForm('document', 'tr').clinical).toEqual(SAMPLE_FORM.clinical)
})

it('test scenario names have an English form', () => {
  for (const o of PIPELINE_OPTIONS) expect(o.labelEn ?? o.label).not.toMatch(TURKISH)
})

it('the same stored history reads in both languages', () => {
  const c = buildSubmittedCase({
    backendCaseId: 'case-1', backendOutcome: 'success', backendFindings: undefined, backendDraft: undefined,
    patient: EMPTY_PATIENT, clinical: EMPTY_CLINICAL, neuro: EMPTY_NEURO, priority: 'Normal',
    intakeMode: 'documents', dicomPreview: null, dicomFiles: [], files: [], built, stamp: '2026-12-18T10:00:00Z', t: trT, vetName: 'Vet',
  })
  expect(buildCaseTimeline(c.timeline, [], trT).map((r) => r.label)).toEqual(['Vaka oluşturuldu', '0 tetkik belgesi yüklendi', 'Analiz: success (case-1)'])
  expect(buildCaseTimeline(c.timeline, [], enT).map((r) => r.label)).toEqual(['Case created', 'Study documents uploaded: 0', 'Analysis: success (case-1)'])
})

it('a failed analysis is described in the chosen language', () => {
  expect(failedAssessment(built, 'timeout', '', trT).ai.summary).toBe('Analiz başarısız: timeout.')
  expect(JSON.stringify(failedAssessment(built, 'timeout', '', enT))).not.toMatch(TURKISH)
  expect(completionMessages('failed', trT)).toMatchObject({ title: 'Analiz başarısız', tone: 'error' })
  for (const outcome of ['failed', 'unsupported', 'success'] as const) {
    const { statusNote, milestone, title } = completionMessages(outcome, enT)
    const [row] = buildCaseTimeline([{ date: '', ...milestone }], [], enT)
    expect([statusNote, title, row.label].join()).not.toMatch(TURKISH)
    expect([title, row.label].join()).not.toContain('case')
  }
})

it('the handoff note to the radiologist follows the language', () => {
  const { patient, clinical, neuro } = sampleForm('cervical', 'tr')
  const note = (p: typeof patient, t: typeof trT) => buildStructuredHistory(p, clinical, neuro, '', t).handoff_notes
  expect(note(patient, trT)).toBe('Klinikten radyoloğa not · Köpek · Fransız Bulldog · Dişi (kısır) · 11 kg')
  expect(note(sampleForm('cervical', 'en').patient, enT)).toBe('Note from clinic to radiologist · Dog · French Bulldog · Female (neutered) · 11 kg')
  expect(note(EMPTY_PATIENT, trT)).toBe('Klinikten radyoloğa not · Köpek · — · cinsiyet belirtilmedi · ? kg')
  expect(note(EMPTY_PATIENT, enT)).toBe('Note from clinic to radiologist · Dog · — · sex not stated · ? kg')
})

it('every history and result text has both languages', () => {
  expect(Object.keys(en.caseLog)).toEqual(Object.keys(tr.caseLog))
  expect(Object.keys(en.caseResult)).toEqual(Object.keys(tr.caseResult))
  expect(JSON.stringify([en.caseLog, en.caseResult])).not.toMatch(TURKISH)
})

it('a new case keeps the reason it was not read, not the general note', () => {
  const reasons = ['DENIED_CONSENT_UNVERIFIED']
  expect(completionMessages('unsupported', trT, reasons).statusNote).toBeUndefined()
  expect(completionMessages('unsupported', trT, []).statusNote).toBe(trT('caseResult.unsupportedNote'))
  const c = buildSubmittedCase({
    backendCaseId: 'case-1', backendOutcome: 'unsupported', backendFindings: undefined, backendDraft: undefined, notAnalyzedReasons: reasons,
    patient: EMPTY_PATIENT, clinical: EMPTY_CLINICAL, neuro: EMPTY_NEURO, priority: 'Normal',
    intakeMode: 'documents', dicomPreview: null, dicomFiles: [], files: [], built, stamp: '', t: trT, vetName: 'Vet',
  })
  expect(manualReviewText(c.notAnalyzedReasons, trT)).toContain('onayı verilmemiş')
})
