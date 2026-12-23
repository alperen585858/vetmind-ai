import { describe, expect, it } from 'vitest'
import {
  canExportApprovedReport,
  printSectionsForCase,
  urgentNoteFor,
} from './reportPrint'
import { recordToVetCase } from '../../../shared/lib/caseMapper'
import type { BackendCaseRecord } from '../../../shared/types'

function approvedRecord(): BackendCaseRecord {
  return {
    case_id: 'case-pdf1',
    created_at: '2026-10-22T10:00:00Z',
    updated_at: '2026-10-22T12:00:00Z',
    status: 'approved',
    patient_name: 'Pasha',
    species: 'canine',
    breed: 'Golden',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    clinical_history: 'Nöbet öyküsü — sentetik',
    classification_confirmed: true,
    study: {
      dicom_available: true,
      study_instance_uid: '1.2.3',
      series_count: 1,
      instance_count: 4,
      metadata_only: true,
    },
    structured_findings: {
      schema_version: '1.1.0',
      case_id: 'case-pdf1',
      source_model_id: 'mock-brain-mri-v1',
      source_kind: 'mock',
      execution_status: 'success',
      findings: [
        {
          finding_id: 'f1',
          finding_code: 'BRAIN-MOCK',
          description: 'Sentetik şüpheli lezyon',
          anatomical_location: 'brain',
          finding_status: 'suspected',
          source_model: 'mock-brain-mri-v1',
          requires_review: true,
          synthetic: true,
        },
      ],
      warnings: ['Mock adapter'],
      no_findings_returned: false,
      absences_not_confirmed: true,
      review_required: true,
    },
    draft_report: {
      report_id: 'rep-1',
      case_id: 'case-pdf1',
      status: 'approved',
      version: 1,
      immutable: true,
      synthetic: true,
      clinically_validated: false,
      generation: {
        provider_id: 'mock-llm',
        model_id: 'mock-draft-v1',
        model_version: '1.0.0-mock',
        generated_at: '2026-10-22T11:00:00Z',
        source_kind: 'mock',
      },
      technique: { text: 'Teknik: sentetik MR protokolü', cited_finding_ids: [] },
      findings: { text: 'Bulgular: sentetik açıklama — ğüşıöç', cited_finding_ids: ['f1'] },
      impression: { text: 'Değerlendirme: uzman incelemesi gerekli', cited_finding_ids: ['f1'] },
      recommendations: { text: 'Öneri: klinik korelasyon', cited_finding_ids: [] },
      validation_warnings: ['Yapısal doğrulama uyarısı örneği'],
      expert_review_status: 'approved',
      reviewer_comment: 'ok',
      rag_citations: [
        {
          source_id: 'rag-1',
          title: 'Demo kaynak',
          section: '1',
          passage: 'RAG pasajı klinik kanıt değildir',
          score: 0.1,
        },
      ],
      rag_note: 'RAG klinik doğrulama değildir',
    },
    review_history: [{ reviewer_id: 'expert-demo', action: 'approve', comment: 'ok' }],
  }
}

describe('reportPrint / PDF data binding', () => {
  it('maps approved backend record for print with Turkish text', () => {
    const c = recordToVetCase(approvedRecord())
    expect(c.status).toBe('onaylandi')
    expect(canExportApprovedReport(c)).toBe(true)
    expect(c.approvedBy).toBe('expert-demo')
    expect(c.reportNo).toMatch(/VMR-/i)

    const sections = printSectionsForCase(c)
    expect(sections.map((s) => s.key)).toEqual([
      'clinical',
      'technique',
      'findings',
      'impression',
      'recommendations',
    ])
    expect(sections.some((s) => s.text.includes('ğüşıöç'))).toBe(true)
    expect(sections.some((s) => s.key === 'ayiriciTanilar')).toBe(false)
  })

  it('prints the comparison before the conclusion and drops source tags', () => {
    const c = recordToVetCase(approvedRecord())
    const d = c.backendDraft!
    const sections = printSectionsForCase({
      ...c,
      backendDraft: {
        ...d,
        impression: { ...d.impression, text: 'Ventrikülomegali ile uyumlu olabilir [F1, S2].' },
        comparison: { prior_case_id: 'case-old', text: 'Değişiklik yok [P1].' } as typeof d.comparison,
      },
    })
    expect(sections.map((s) => s.key)).toEqual(['clinical', 'technique', 'findings', 'comparison', 'impression', 'recommendations'])
    expect(sections[3].text).toBe('Değişiklik yok.')
    expect(sections[4].text).toBe('Ventrikülomegali ile uyumlu olabilir.')
  })

  it('shows the whole history, and no clinical information without a report body', () => {
    const c = recordToVetCase({ ...approvedRecord(), clinical_history: 'Nöbet.\nİki haftadır sürüyor.' })
    expect(printSectionsForCase(c)[0].text).toBe('Nöbet.\nİki haftadır sürüyor.')
    const d = c.backendDraft!
    const empty = { text: '', cited_finding_ids: [] }
    expect(
      printSectionsForCase({
        ...c,
        backendDraft: { ...d, technique: empty, findings: empty, impression: empty, recommendations: empty },
      }),
    ).toEqual([])
  })

  it('keeps an urgent note on its version and later ones, until a new flag replaces it', () => {
    const flag = (note: string, report_version: number) => ({ note, flagged_by: 'expert-demo', flagged_at: '2026-10-22T12:00:00Z', report_version })
    const c = recordToVetCase({ ...approvedRecord(), critical_finding: flag('yeni', 4), earlier_critical_findings: [flag('eski', 2)] })
    expect([1, 2, 3, 4].map((v) => urgentNoteFor(c, v)?.note ?? null)).toEqual([null, 'eski', 'eski', 'yeni'])
    expect(urgentNoteFor(recordToVetCase(approvedRecord()), 1)).toBeNull()
    const withdrawn = { ...flag('yanlış', 2), withdrawn_at: '2026-10-23T12:00:00Z', withdrawn_after_version: 3 }
    const w = recordToVetCase({ ...approvedRecord(), critical_finding: null, earlier_critical_findings: [flag('eski', 1), withdrawn] })
    expect([1, 2, 3, 4].map((v) => urgentNoteFor(w, v)?.note ?? null)).toEqual(['eski', 'yanlış', 'yanlış', null])
  })

  it('refuses export when not approved or missing body', () => {
    const c = recordToVetCase(approvedRecord())
    expect(canExportApprovedReport({ ...c, status: 'uzman_incelemesinde' })).toBe(false)
    expect(
      canExportApprovedReport({
        ...c,
        backendDraft: undefined,
        report: undefined,
      }),
    ).toBe(false)
  })
})
