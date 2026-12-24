import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTranslator, loadLocale } from '../../i18n'
import { setBackendTokens } from '../auth/session'
import { isOutage, presentApiError } from '../lib/apiErrors'
import { backendLogout } from './auth'
import { BackendTimeoutError, fetchWithAuth, request } from './client'
import { confirmDicomClassification, confirmDocumentIngest } from './dicom'
import { askCaseAiChat } from './messaging'
import { submitBackendReview } from './reports'

const MINUTE = 60_000

/** A server that takes the request and never answers; like fetch, it ends when aborted. */
const silent = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  })

/** Answers at once, then sends one part of the body after each wait; a last `null` never ends it. */
const trickle = (waits: number[], ends: boolean) => (_url: string, init?: RequestInit) => {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
      for (const ms of waits) {
        await new Promise((r) => setTimeout(r, ms))
        controller.enqueue(new TextEncoder().encode('1'))
      }
      if (ends) controller.close()
    },
  })
  return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'application/dicom', 'X-Test': 'kept' } }))
}

/** What became of the call: its value or error, or "waiting". */
function watch(call: Promise<unknown>) {
  const seen: { value: unknown } = { value: 'waiting' }
  call.then((v) => (seen.value = v), (e: unknown) => (seen.value = e))
  return seen
}

function stubStorage(data: Record<string, string> = {}) {
  const storage = {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('sessionStorage', storage)
}

const t = createTranslator('tr')
const said = (value: unknown) => presentApiError(value, t).message

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('gives up on a server that takes the request and stays silent', async () => {
  vi.stubGlobal('fetch', silent)
  const call = watch(request('/cases'))
  await vi.advanceTimersByTimeAsync(MINUTE - 1)
  expect(call.value).toBe('waiting')
  await vi.advanceTimersByTimeAsync(1)
  expect(isOutage(call.value)).toBe(true)
  expect(said(call.value)).toBe(t('auth.backendTimeout'))
})

it('says that a change may have been stored', async () => {
  vi.stubGlobal('fetch', silent)
  const call = watch(request('/cases', { method: 'POST', body: '{}' }))
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(said(call.value)).toBe(t('auth.backendTimeoutChange'))
})

it('gives up when the answer stops half way, for data and for files', async () => {
  vi.stubGlobal('fetch', trickle([10], false))
  const calls = [watch(request('/cases')), watch(fetchWithAuth('/cases/a/dicom/files/0'))]
  await vi.advanceTimersByTimeAsync(MINUTE + 20)
  for (const call of calls) expect(said(call.value)).toBe(t('auth.backendTimeout'))
})

it('lets a slow download run as long as data keeps coming', async () => {
  vi.stubGlobal('fetch', trickle([50_000, 50_000, 50_000], true))
  const call = fetchWithAuth('/cases/a/dicom/files/0')
  await vi.advanceTimersByTimeAsync(151_000)
  const res = await call
  expect([await res.text(), res.headers.get('X-Test')]).toEqual(['111', 'kept'])
})

it('waits for the language model past the proxy limit of ten minutes, not for ever', async () => {
  vi.stubGlobal('fetch', silent)
  const call = watch(askCaseAiChat('case-1', 'kısalt'))
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(call.value).toBe('waiting')
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(said(call.value)).toBe(t('auth.backendTimeoutChange'))
})

it('sets no limit on an upload and gives a large body the long one', async () => {
  vi.stubGlobal('fetch', silent)
  const file = watch(request('/documents/upload', { method: 'POST', body: new FormData() }))
  const large = watch(request('/cases/a/evidence', { method: 'POST', body: 'x'.repeat(300_000) }))
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(large.value).toBe('waiting')
  await vi.advanceTimersByTimeAsync(50 * MINUTE)
  expect(large.value).toBeInstanceOf(Error)
  expect(file.value).toBe('waiting')
})

it('still reports a cancelled request as cancelled', async () => {
  vi.stubGlobal('fetch', silent)
  const stop = new AbortController()
  const call = watch(request('/cases', { signal: stop.signal }))
  stop.abort()
  await vi.advanceTimersByTimeAsync(0)
  expect((call.value as Error).name).toBe('AbortError')
  expect(vi.getTimerCount()).toBe(0)
})

it('carries the whole sentence in the language of the page, for screens that show the message as it is', async () => {
  await loadLocale('en')
  const en = createTranslator('en')
  expect(new BackendTimeoutError('PUT').message).toBe(t('auth.backendTimeoutChange'))
  vi.stubGlobal('document', { documentElement: { lang: 'en' } })
  expect(new BackendTimeoutError('PUT').message).toBe(en('auth.backendTimeoutChange'))
  expect(new BackendTimeoutError().message).toBe(en('auth.backendTimeout'))
})

it('gives approval and confirmation the long limit', async () => {
  vi.stubGlobal('fetch', silent)
  stubStorage({ 'vetmind.demo.session': JSON.stringify({ accountId: 'x', email: 'expert@demo.local', role: 'expert', name: 'X' }) })
  const calls = [
    watch(submitBackendReview('case-1', { action: 'approve' })),
    watch(confirmDocumentIngest('doc-1')),
    watch(confirmDicomClassification({ ingestId: 'dcm-1', acceptSuggestion: true })),
  ]
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(calls.map((c) => c.value)).toEqual(['waiting', 'waiting', 'waiting'])
})

it('ends the token refresh and the logout too, so nothing waits behind them', async () => {
  stubStorage()
  setBackendTokens({ access_token: 'old', refresh_token: 'refresh-1' })
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    /refresh|logout/.test(url) ? silent(url, init) : Promise.resolve(new Response('{"detail":"expired"}', { status: 401 })),
  )
  const calls = [watch(request('/cases')), watch(backendLogout())]
  await vi.advanceTimersByTimeAsync(MINUTE - 1)
  expect(calls.map((c) => c.value)).toEqual(['waiting', 'waiting'])
  await vi.advanceTimersByTimeAsync(1)
  await vi.waitFor(() => expect(calls.map((c) => c.value)).not.toContain('waiting'))
})

it('does not speak of a change after a sign-in or a preview', () => {
  const stored = (method: string, path: string) => new BackendTimeoutError(method, path).mayBeStored
  expect(['/auth/login', '/auth/mfa/verify', '/public/report-view', '/cases/a/report/preview.pdf'].some((p) => stored('POST', p))).toBe(false)
  expect(['/auth/password/change', '/auth/register', '/cases/a/review'].every((p) => stored('POST', p))).toBe(true)
})

it('keeps an answer without a body', async () => {
  // Chromium gives a 204 an empty stream as its body, and a new Response(…, 204) refuses any body.
  const empty = () => Object.defineProperty(new Response(null, { status: 204 }), 'body', { value: new Response('').body })
  vi.stubGlobal('fetch', () => Promise.resolve(empty()))
  expect((await fetchWithAuth('/x')).status).toBe(204)
  expect(await request('/x')).toBeUndefined()
})

it('no screen names an outage by itself, which would hide the time limit', () => {
  const files = import.meta.glob('../../features/**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  expect(Object.keys(files).length).toBeGreaterThan(50)
  expect(Object.keys(files).filter((f) => files[f]!.includes("t('auth.backendUnreachable')"))).toEqual([])
})
