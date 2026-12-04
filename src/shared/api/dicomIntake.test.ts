import { afterEach, expect, it, vi } from 'vitest'
import { confirmDicomClassification } from './dicom'
afterEach(() => vi.unstubAllGlobals())
it('sends final demographics, clinical history and STAT at confirmation', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await confirmDicomClassification({ ingestId: 'ingest-a', acceptSuggestion: true,
    species: 'Kedi', breed: '', patientAgeYears: 7, priority: 'stat',
    clinicalHistoryStructured: { medications: 'Test', weight_kg: 12, neutered: true },
  })
  const options = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
  expect(JSON.parse(options.body as string)).toMatchObject({ species: 'feline', breed: '', patient_age_years: 7,
    priority: 'stat', clinical_history_structured: { medications: 'Test', weight_kg: 12, neutered: true } })
})
it('omits corrected demographics for legacy confirmation callers', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  await confirmDicomClassification({ ingestId: 'ingest-a', acceptSuggestion: true })
  const options = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
  const body = JSON.parse(options.body as string)
  expect(body).not.toHaveProperty('species')
  expect(body).not.toHaveProperty('breed')
})
