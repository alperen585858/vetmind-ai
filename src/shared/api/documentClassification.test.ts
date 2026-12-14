import { afterEach, expect, it, vi } from 'vitest'
import { confirmDocumentIngest, uploadDocuments } from './dicom'
import { updateDocumentClassification } from './cases'

afterEach(() => vi.unstubAllGlobals())
it('sends selected modality and region as upload form hints', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await uploadDocuments({ files: [], patientName: 'Pisi', species: 'Kedi', modalityHint: 'MR', anatomicalRegionHint: 'THORACOLUMBAR' })
  const form = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData
  expect(form.get('modality_hint')).toBe('MR')
  expect(form.get('anatomical_region_hint')).toBe('THORACOLUMBAR')
})
it('keeps omitted hints absent for legacy callers', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await uploadDocuments({ files: [], patientName: 'Pisi', species: 'Kedi' })
  const form = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData
  expect(form.has('modality_hint')).toBe(false)
  expect(form.has('anatomical_region_hint')).toBe(false)
})
it('saves a later manual selection through the classification endpoint', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await updateDocumentClassification('case-1', 'CT', 'CERVICAL')
  const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toContain('/cases/case-1/classification')
  expect(options.method).toBe('PATCH')
  expect(JSON.parse(options.body as string)).toEqual({ modality: 'CT', anatomical_region: 'CERVICAL' })
})
it('sends one clinical document type per file (#288)', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  const files = [new File(['a'], 'bt.txt'), new File(['b'], 'not.txt')]
  await uploadDocuments({ files, documentTypes: ['ct_report', ''], patientName: 'Pisi', species: 'Kedi' })
  const form = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData
  expect(form.getAll('document_types')).toEqual(['ct_report', ''])
})
it('keeps age, priority and the structured history on a document case (#285)', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await confirmDocumentIngest('doc-1', {
    patientAgeYears: 4,
    priority: 'stat',
    clinicalHistoryStructured: { medications: 'Örnek ilaç' } as never,
  })
  const body = JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
  expect(body).toEqual({ patient_age_years: 4, priority: 'stat', clinical_history_structured: { medications: 'Örnek ilaç' } })
  await confirmDocumentIngest('doc-2')
  expect(JSON.parse((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({})
})
