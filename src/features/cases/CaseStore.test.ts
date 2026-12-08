import { describe, expect, it } from 'vitest'
import type { BackendCaseSummary } from '../../shared/types'
import { mergeBackendCases, summaryToVetCase } from '../../shared/lib/caseMapper'
import { mergePage } from './CaseStore'

function row(id: string, status: BackendCaseSummary['status'] = 'awaiting_review'): BackendCaseSummary {
  return {
    case_id: id,
    patient_name: `Pax ${id}`,
    species: 'canine',
    breed: 'Golden',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status,
    created_at: '2026-10-22T10:00:00Z',
    classification_confirmed: true,
  }
}

describe('CaseStore paging', () => {
  it('a later page keeps the cases already loaded from earlier pages', () => {
    const page1 = ['case-a', 'case-b'].map((id) => summaryToVetCase(row(id)))
    const page2 = ['case-c'].map((id) => summaryToVetCase(row(id)))
    const afterFirst = mergePage([], page1)
    const afterSecond = mergePage(afterFirst, page2)
    expect(afterSecond.map((c) => c.id)).toEqual(['case-c', 'case-a', 'case-b'])
  })

  it('a page refreshes rows it contains and keeps a loaded detail record', () => {
    const loaded = { ...summaryToVetCase(row('case-a')), backendFindings: 'Bulgu', detailLoadedStatus: 'x' } as never
    const other = summaryToVetCase(row('case-b'))
    const next = mergePage([loaded, other], [summaryToVetCase(row('case-a', 'approved'))])
    const a = next.find((c) => c.id === 'case-a')
    expect(a?.status).toBe('onaylandi')
    expect(next.map((c) => c.id)).toContain('case-b')
  })

  it('only the complete load drops cases removed on the server', () => {
    const local = ['case-a', 'case-b'].map((id) => summaryToVetCase(row(id)))
    const page = [summaryToVetCase(row('case-a'))]
    expect(mergePage(local, page).map((c) => c.id)).toEqual(['case-a', 'case-b'])
    expect(mergeBackendCases(local, page).map((c) => c.id)).toEqual(['case-a'])
  })
})
