import { describe, expect, it } from 'vitest'
import {
  analysisStatusLabel,
  caseBelongsToOwner,
  caseStatusFromLifecycle,
  clinicalModuleFromStudy,
  expertReviewLabel,
  mergeBackendCases,
  recordToVetCase,
  summaryToVetCase,
} from './caseMapper'
import type { BackendCaseRecord, BackendCaseSummary, VetCase } from '../types'

function ownerCase(partial: Partial<VetCase> & Pick<VetCase, 'petOwnerSubject'> & { ownerName?: string }): VetCase {
  return {
    id: 'case-x',
    no: 'VM-X',
    patient: {
      name: 'Pax',
      species: 'Köpek',
      breed: 'Golden',
      sex: 'Erkek',
      neutered: true,
      age: 5,
      weight: 30,
      ownerName: partial.ownerName ?? '',
      ownerPhone: '',
    },
    clinical: {
      complaint: '',
      onset: 'Akut',
      course: 'Stabil',
      medications: '',
      history: '',
    },
    neuro: {
      consciousness: 'Uyanık',
      gait: 'Normal',
      limbs: [],
      posturalThoracic: 'Normal',
      posturalPelvic: 'Normal',
      reflexThoracic: 'Normal',
      reflexPelvic: 'Normal',
      cranialNervesStatus: 'Normal',
      cranialNerves: [],
      deepPain: 'Değerlendirilmedi',
      hyperesthesia: 'Yok',
    },
    documents: [],
    status: 'onaylandi',
    module: 'Nöroloji',
    priority: 'Normal',
    createdAt: '2026-10-22',
    clinic: '',
    vetName: '',
    corrections: [],
    timeline: [],
    petOwnerSubject: partial.petOwnerSubject,
  }
}

describe('caseMapper list/detail helpers', () => {
  it('maps summary fields used by case list filters', () => {
    const summary: BackendCaseSummary = {
      case_id: 'case-abc',
      patient_name: 'Pax',
      species: 'canine',
      breed: 'Golden',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      status: 'awaiting_review',
      created_at: '2026-10-22T10:00:00Z',
      classification_confirmed: true,
      study_instance_uid: '1.2.3',
      series_count: 2,
      instance_count: 12,
    }
    const mapped = summaryToVetCase(summary)
    expect(mapped.patient.name).toBe('Pax')
    expect(mapped.patient.breed).toBe('Golden')
    expect(mapped.modality).toBe('MR')
    expect(mapped.anatomicalRegion).toBe('BRAIN')
    expect(mapped.module).toBe('Nöroloji')
    expect(mapped.studyInstanceUid).toBe('1.2.3')
    expect(clinicalModuleFromStudy('THORAX', 'XR')).toBe('Toraks')
    expect(clinicalModuleFromStudy('CERVICAL', 'MR')).toBe('Nöroloji')
    expect(mapped.seriesCount).toBe(2)
    expect(mapped.status).toBe('uzman_incelemesinde')
    expect(analysisStatusLabel(mapped.status)).toMatch(/Tamamlandı|mock|analiz/i)
    expect(expertReviewLabel(mapped.status)).toBe('Bekliyor')
  })

  it('maps backend species other to Diğer', () => {
    expect(
      summaryToVetCase({
        case_id: 'case-x',
        patient_name: 'Exotic',
        species: 'other',
        breed: '',
        modality: 'MR',
        anatomical_region: 'BRAIN',
        status: 'created',
        created_at: '2026-10-22T10:00:00Z',
        classification_confirmed: false,
      }).patient.species,
    ).toBe('Diğer')
  })

  it('maps reserved classification lifecycle to draft', () => {
    expect(caseStatusFromLifecycle('awaiting_classification_confirmation')).toBe('taslak')
    expect(caseStatusFromLifecycle('failed')).toBe('analiz_basarisiz')
  })

  it('hydrates neuro exam and demographics from structured clinical history', () => {
    const record = {
      case_id: 'case-neuro',
      patient_name: 'Rex',
      study: { dicom_available: false },
      species: 'canine',
      breed: 'Shepherd',
      patient_age_years: 5,
      modality: 'MR',
      anatomical_region: 'BRAIN',
      status: 'awaiting_review',
      clinical_history: 'Ataksi',
      clinical_history_structured: {
        complaint: 'Ataksi',
        sex: 'Dişi',
        weight_kg: 22.5,
        neutered: true,
        neuro_exam: {
          consciousness: 'Depresif',
          gait: 'Ataksi',
          limbs: ['Sol arka'],
          deepPain: 'Var',
          hyperesthesia: 'Servikal',
          posturalThoracic: 'Azalmış',
          posturalPelvic: 'Azalmış',
          reflexThoracic: 'Azalmış',
          reflexPelvic: 'Azalmış',
          cranialNerves: [],
        },
      },
      created_at: '2026-10-22T10:00:00Z',
      updated_at: '2026-10-22T10:00:00Z',
      classification_confirmed: true,
    } as BackendCaseRecord
    const mapped = recordToVetCase(record)
    expect(mapped.patient.sex).toBe('Dişi')
    expect(mapped.patient.weight).toBe(22.5)
    expect(mapped.patient.neutered).toBe(true)
    expect(mapped.neuro.gait).toBe('Ataksi')
    expect(mapped.neuro.consciousness).toBe('Depresif')
    expect(mapped.neuro.limbs).toEqual(['Sol arka'])
  })
  it('leaves sex, neuter status, onset and course empty when the vet did not record them', () => {
    const mapped = recordToVetCase({
      case_id: 'case-dicom-only',
      patient_name: 'Test vaka_01',
      study: { dicom_available: true },
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      status: 'awaiting_review',
      clinical_history: 'Anonim test verisi.',
      created_at: '2026-12-03T10:00:00Z',
      updated_at: '2026-12-03T10:00:00Z',
      classification_confirmed: true,
    } as BackendCaseRecord)
    expect(mapped.patient.sex).toBe('')
    expect(mapped.patient.neutered).toBeNull()
    expect(mapped.clinical.onset).toBe('')
    expect(mapped.clinical.course).toBe('')
  })
})

describe('attached documents (#70)', () => {
  const base = {
    case_id: 'case-docs',
    patient_name: 'Rex',
    species: 'canine',
    modality: 'OTHER',
    anatomical_region: 'UNKNOWN',
    status: 'awaiting_review',
    created_at: '2026-11-26T10:00:00Z',
    updated_at: '2026-11-26T10:00:00Z',
    classification_confirmed: true,
  }

  it('lists documents attached to a case with their extracted text', () => {
    const mapped = recordToVetCase({
      ...base,
      study: { dicom_available: false },
      document_context: {
        documents: [
          { filename: 'kan.pdf', content_kind: 'pdf', extracted_text: 'ALT 120', char_count: 7 },
          { filename: 'not.txt', content_kind: 'text', extracted_text: 'Uzun metin', char_count: 9000, text_truncated: true },
          { filename: 'foto.png', content_kind: 'png', extracted_text: null },
        ],
      },
    } as unknown as BackendCaseRecord)
    expect(mapped.documents.map((d) => [d.name, d.type])).toEqual([
      ['kan.pdf', 'PDF'],
      ['not.txt', 'Metin'],
      ['foto.png', 'Görsel'],
    ])
    expect(mapped.documents[0].rawText).toBe('ALT 120')
    expect(mapped.documents[1].rawText).toBe('Uzun metin …')
    expect(mapped.documents[2].rawText).toBe('')
    expect(mapped.documents.every((d) => d.extracted.length === 0)).toBe(true)
  })

  it("shows the vet's document type when one was saved (#288)", () => {
    const mapped = recordToVetCase({
      ...base,
      study: { dicom_available: false },
      document_context: {
        documents: [
          { filename: 'bt.pdf', content_kind: 'pdf', document_type: 'ct_report' },
          { filename: 'eski.pdf', content_kind: 'pdf', document_type: null },
        ],
      },
    } as unknown as BackendCaseRecord)
    expect(mapped.documents.map((d) => d.type)).toEqual(['BT Raporu', 'PDF'])
  })

  it('keeps the DICOM entry first and has no documents without a document context', () => {
    const withDicom = recordToVetCase({
      ...base,
      study: { dicom_available: true, study_instance_uid: '1.2.3', instance_count: 4 },
      document_context: { documents: [{ filename: 'kan.pdf', content_kind: 'pdf', extracted_text: 'x' }] },
    } as unknown as BackendCaseRecord)
    expect(withDicom.documents.map((d) => d.name)).toEqual(['DICOM 1.2.3', 'kan.pdf'])
    const none = recordToVetCase({ ...base, study: { dicom_available: false } } as unknown as BackendCaseRecord)
    expect(none.documents).toEqual([])
  })
})

describe('draft case detail (#116)', () => {
  const draft = {
    case_id: 'case-draft',
    patient_name: 'Pisi',
    species: 'feline',
    modality: 'MR',
    anatomical_region: 'THORACOLUMBAR',
    status: 'created',
    clinical_history: 'Arka bacaklarda güçsüzlük',
    created_at: '2026-11-27T10:00:00Z',
    updated_at: '2026-11-27T10:00:00Z',
    study: { dicom_available: false },
  } as unknown as BackendCaseRecord

  it('marks a full record with the status it was loaded at', () => {
    const mapped = recordToVetCase(draft)
    expect(mapped.status).toBe('taslak')
    expect(mapped.detailLoadedStatus).toBe('taslak')
    expect(mapped.clinical.history).toBe('Arka bacaklarda güçsüzlük')
  })

  it('keeps a loaded draft record when the list refreshes with a summary', () => {
    const loaded = recordToVetCase(draft)
    const summary = { ...loaded, clinical: { ...loaded.clinical, history: '', complaint: '' }, detailLoadedStatus: undefined }
    const [merged] = mergeBackendCases([loaded], [summary])
    expect(merged.clinical.history).toBe('Arka bacaklarda güçsüzlük')
    expect(merged.detailLoadedStatus).toBe('taslak')
  })
})

describe('caseBelongsToOwner', () => {
  it('matches pet_owner_subject email and ignores orphan approved cases', () => {
    const mine = ownerCase({ petOwnerSubject: 'owner@demo.local' })
    const orphan = ownerCase({ petOwnerSubject: undefined, ownerName: '' })
    const opts = { email: 'owner@demo.local', name: 'Mehmet Yılmaz' }
    expect(caseBelongsToOwner(mine, opts)).toBe(true)
    expect(caseBelongsToOwner(orphan, opts)).toBe(false)
  })

  it('falls back to patient.ownerName for local rows without petOwnerSubject', () => {
    const byEmail = ownerCase({ petOwnerSubject: undefined, ownerName: 'owner@demo.local' })
    const byName = ownerCase({ petOwnerSubject: undefined, ownerName: 'Mehmet Yılmaz' })
    expect(caseBelongsToOwner(byEmail, { email: 'owner@demo.local', name: 'Mehmet Yılmaz' })).toBe(true)
    expect(caseBelongsToOwner(byName, { email: 'owner@demo.local', name: 'Mehmet Yılmaz' })).toBe(true)
  })
})

describe('status note', () => {
  const base = {
    case_id: 'case-note',
    patient_name: 'Pax',
    study: { dicom_available: true },
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status: 'rejected',
    created_at: '2026-12-03T10:00:00Z',
    updated_at: '2026-12-03T10:00:00Z',
    classification_confirmed: true,
  }

  it('is only the radiologist comment, never a modality label shown as the reason', () => {
    expect(recordToVetCase(base as BackendCaseRecord).statusNote).toBeUndefined()
    expect(
      recordToVetCase({ ...base, draft_report: {
          technique: { text: 'T' },
          findings: { text: 'F' },
          impression: { text: 'I' },
          recommendations: { text: 'R' },
          differentials: [],
          reviewer_comment: '  Görüntüler yetersiz.  ',
        } } as unknown as BackendCaseRecord)
        .statusNote,
    ).toBe('Görüntüler yetersiz.')
    expect(summaryToVetCase({ ...base, series_count: 1, instance_count: 1 } as unknown as BackendCaseSummary).statusNote).toBeUndefined()
  })
})

describe('AI draft after the specialist has saved edits', () => {
  const base = {
    case_id: 'case-ai-original',
    status: 'awaiting_review',
    patient_name: 'Pamuk',
    species: 'cat',
    created_at: '2026-12-03T10:00:00Z',
    updated_at: '2026-12-03T10:00:00Z',
    classification_confirmed: true,
  }
  const saved = {
    technique: { text: 'T' },
    findings: { text: 'Uzmanın düzelttiği bulgu.' },
    impression: { text: 'I' },
    recommendations: { text: 'R' },
    differentials: [],
  }

  it('keeps the frozen model text as the AI draft and the saved text as the report', () => {
    const vc = recordToVetCase({
      ...base,
      draft_report: { ...saved, ai_sections: { technique: 'T', findings: 'Modelin bulgusu.', impression: 'I', recommendations: 'R' } },
    } as unknown as BackendCaseRecord)
    expect(vc.report?.bulgular).toBe('Uzmanın düzelttiği bulgu.')
    expect(vc.aiDraft?.bulgular).toBe('Modelin bulgusu.')
  })

  it('falls back to the draft when no frozen model text exists (manual report)', () => {
    const vc = recordToVetCase({ ...base, draft_report: { ...saved, ai_sections: {} } } as unknown as BackendCaseRecord)
    expect(vc.aiDraft?.bulgular).toBe('Uzmanın düzelttiği bulgu.')
  })
})
