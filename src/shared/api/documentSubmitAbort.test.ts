import { afterEach, expect, it, vi } from 'vitest'
import { confirmDocumentAndAnalyze, uploadDocuments } from './dicom'

/** #298: "Analizi durdur" while documents upload never leaves a case behind. */
afterEach(() => vi.unstubAllGlobals())

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

it('passes the stop signal to the upload request', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ok({ ingest_id: 'doc-1' }))
  vi.stubGlobal('fetch', fetch)
  const ctrl = new AbortController()
  await uploadDocuments({ files: [], patientName: 'Pisi', species: 'Kedi', signal: ctrl.signal })
  expect(fetch.mock.calls[0][1]?.signal).toBe(ctrl.signal)
})

it('does not confirm an upload that was stopped', async () => {
  const fetch = vi.fn(async () => ok({}))
  vi.stubGlobal('fetch', fetch)
  const ctrl = new AbortController()
  ctrl.abort()
  await expect(confirmDocumentAndAnalyze('doc-1', { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).not.toHaveBeenCalled()
})

it('cancels the draft case when the stop lands while it is being created', async () => {
  const ctrl = new AbortController()
  const fetch = vi.fn(async (url: string) => {
    if (url.includes('/confirm')) {
      ctrl.abort()
      return ok({ case_id: 'case-x' })
    }
    return ok({ case_id: 'case-x', status: 'cancelled' })
  })
  vi.stubGlobal('fetch', fetch)
  await expect(confirmDocumentAndAnalyze('doc-1', { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' })
  const urls = fetch.mock.calls.map((c) => String(c[0]))
  expect(urls.some((u) => u.includes('/cases/case-x/cancel'))).toBe(true)
  expect(urls.some((u) => u.includes('/analyze'))).toBe(false)
})
