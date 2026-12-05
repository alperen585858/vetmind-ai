import { afterEach, expect, it, vi } from 'vitest'
import { uploadDicomFiles } from './dicom'

type Listener = (e: { lengthComputable: boolean; loaded: number; total: number }) => void

/** Minimal XMLHttpRequest stand-in: reports two progress steps, then answers. */
class FakeXhr {
  static last: FakeXhr | null = null
  static status = 200
  static body = '{"ingest_id":"ing-1","blocked":false,"issues":[],"study":null,"classification":null,"note":""}'
  method = ''
  url = ''
  headers: Record<string, string> = {}
  status = 0
  statusText = ''
  responseText = ''
  sent: unknown = null
  upload: { onprogress: Listener | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  withCredentials = false
  constructor() {
    FakeXhr.last = this
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k.toLowerCase()] = v
  }
  getAllResponseHeaders() {
    return 'content-type: application/json\r\n'
  }
  abort() {
    this.onabort?.()
  }
  send(body: unknown) {
    this.sent = body
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 40, total: 100 })
      this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 })
      this.status = FakeXhr.status
      this.statusText = FakeXhr.status === 200 ? 'OK' : 'Bad Request'
      this.responseText = FakeXhr.body
      this.onload?.()
    })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  FakeXhr.status = 200
  FakeXhr.body = '{"ingest_id":"ing-1","blocked":false,"issues":[],"study":null,"classification":null,"note":""}'
})

const file = () => new File([new Uint8Array(8)], 'a.dcm', { type: 'application/dicom' })

it('reports upload progress and still parses the JSON answer', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const seen: [number, number][] = []
  const res = await uploadDicomFiles({ files: [file()], patientName: 'Pax', species: 'Köpek', onUploadProgress: (l, t) => seen.push([l, t]) })
  expect(res.ingest_id).toBe('ing-1')
  expect(seen).toEqual([[40, 100], [100, 100]])
  expect(fetch).not.toHaveBeenCalled()
  expect(FakeXhr.last!.method).toBe('POST')
  expect(FakeXhr.last!.url).toMatch(/\/dicom\/upload$/)
  expect(FakeXhr.last!.sent).toBeInstanceOf(FormData)
  // The browser sets the multipart boundary; we must not.
  expect(FakeXhr.last!.headers['content-type']).toBeUndefined()
})

it('turns an error answer into the usual API error', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  FakeXhr.status = 400
  FakeXhr.body = '{"detail":"too big"}'
  await expect(uploadDicomFiles({ files: [file()], patientName: 'Pax', species: 'Köpek', onUploadProgress: () => {} })).rejects.toMatchObject({
    status: 400,
  })
})

it('keeps using fetch when nobody asks for progress', async () => {
  const fetch = vi.fn(async () => new Response(FakeXhr.body, { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  FakeXhr.last = null
  await uploadDicomFiles({ files: [file()], patientName: 'Pax', species: 'Köpek' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(FakeXhr.last).toBeNull()
})
