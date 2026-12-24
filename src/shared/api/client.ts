import { translate } from '../../i18n'
import { isLocale } from '../../i18n/types'
import {
  getBackendAccessToken,
  getBackendRefreshToken,
  loadSession,
  setBackendAccessToken,
  setBackendTokens,
} from '../auth/session'
import { fetchWithLimit, REQUEST_SILENCE_MS, silenceLimit, SilentServerError } from './timeLimit'

export const API_BASE = '/api/v1'

export class BackendUnavailableError extends Error {
  // Shown to users; the developer hint (start the backend) lives in README §4.
  // Prefer presentApiError() / auth.backendUnreachable for locale-aware UI.
  constructor(message = 'Sunucuya ulaşılamıyor. Lütfen biraz sonra tekrar deneyin.') {
    super(message)
    this.name = 'BackendUnavailableError'
  }
}

/** POST requests that store nothing the user would have to look for: sign-in, public report link, previews. */
const POST_WITHOUT_CHANGE = /^\/(auth\/(login|mfa\/verify)$|public\/)|\/(final-look|preview|preview\.pdf)$/

/** The server took the request and then stayed silent (timeLimit.ts). */
export class BackendTimeoutError extends BackendUnavailableError {
  /** The request was to change something: it may have been stored all the same. */
  readonly mayBeStored: boolean
  constructor(method = 'GET', path = '') {
    const mayBeStored = method.toUpperCase() !== 'GET' && !POST_WITHOUT_CHANGE.test(path)
    // Many screens show ``message`` as it is, so it is the whole sentence in the reader's language.
    const lang = typeof document === 'undefined' ? '' : document.documentElement?.lang
    super(translate(isLocale(lang) ? lang : 'tr', mayBeStored ? 'auth.backendTimeoutChange' : 'auth.backendTimeout'))
    this.name = 'BackendTimeoutError'
    this.mayBeStored = mayBeStored
  }
}

/** What a failed send means to the caller; a cancelled request stays an AbortError. */
function sendError(err: unknown, path: string, method?: string): Error {
  if (err instanceof Error && err.name === 'AbortError') return err
  return err instanceof SilentServerError ? new BackendTimeoutError(method, path) : new BackendUnavailableError()
}

/** HTTP API failure with optional stable ``code`` for i18n. */
export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly params?: Record<string, string | number>
  readonly detail: unknown
  /** Server's X-Request-ID: matches the error to the backend log line. */
  readonly requestId?: string

  constructor(opts: {
    status: number
    message: string
    code?: string
    params?: Record<string, string | number>
    detail?: unknown
    requestId?: string
  }) {
    super(opts.message)
    this.name = 'ApiError'
    this.status = opts.status
    this.code = opts.code
    this.params = opts.params
    this.detail = opts.detail
    this.requestId = opts.requestId
  }
}

/**
 * Frontend stopped polling (unmount / navigation / user cancel).
 * Does NOT cancel the backend AnalysisJob — the worker may still finish.
 */
export class PollingCancelledError extends Error {
  readonly jobId?: string
  constructor(message = 'Job polling cancelled by client', jobId?: string) {
    super(message)
    this.name = 'PollingCancelledError'
    this.jobId = jobId
  }
}

export function throwIfAborted(signal: AbortSignal | undefined, jobId?: string): void {
  if (signal?.aborted) {
    throw new PollingCancelledError('Job polling cancelled by client', jobId)
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PollingCancelledError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new PollingCancelledError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function formatDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (detail && typeof detail === 'object' && 'message' in detail) {
    return String((detail as { message: unknown }).message)
  }
  try {
    return JSON.stringify(detail)
  } catch {
    return 'Request failed'
  }
}

export function parseApiDetail(detail: unknown): {
  message: string
  code?: string
  params?: Record<string, string | number>
} {
  if (typeof detail === 'string') {
    return { message: detail }
  }
  // FastAPI 422 validation: detail is [{ loc, msg, type }, ...]
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((item) => {
        if (!item || typeof item !== 'object') return formatDetail(item)
        const row = item as Record<string, unknown>
        if (typeof row.msg === 'string') return row.msg
        if (typeof row.message === 'string') return row.message
        return formatDetail(item)
      })
      .filter(Boolean)
    return {
      message: msgs.length ? msgs.join('; ') : 'Validation failed',
      code: 'validation_error',
      params: msgs.length > 1 ? { count: msgs.length } : undefined,
    }
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as Record<string, unknown>
    const message =
      typeof obj.message === 'string'
        ? obj.message
        : formatDetail(detail)
    const code = typeof obj.code === 'string' ? obj.code : undefined
    const params: Record<string, string | number> = {}
    for (const key of ['minutes', 'min', 'max', 'count'] as const) {
      const v = obj[key]
      if (typeof v === 'number' || typeof v === 'string') params[key] = v
    }
    return {
      message,
      code,
      params: Object.keys(params).length ? params : undefined,
    }
  }
  return { message: formatDetail(detail) }
}

/** Fired on `window` when the backend session cannot be renewed (user must sign in again). */
export const AUTH_EXPIRED_EVENT = 'vetmind:auth-expired'

let refreshInFlight: Promise<boolean> | null = null

function endBackendSession() {
  setBackendAccessToken(null)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
}

/**
 * Exchange the stored refresh token for a new token pair. Concurrent callers in this tab
 * share one request: refresh tokens are single-use, so two parallel refreshes would look
 * like reuse. Other tabs share localStorage, so a refusal is checked against storage first.
 * Returns false when the session cannot be renewed (tokens are then cleared and
 * AUTH_EXPIRED_EVENT fires) or on a network error (tokens are kept).
 */
export function refreshBackendSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight
  const refreshToken = getBackendRefreshToken()
  if (!refreshToken) {
    // Signed in before refresh tokens existed (or storage was cleared): nothing can renew it.
    endBackendSession()
    return Promise.resolve(false)
  }
  refreshInFlight = (async () => {
    try {
      // Every request that gets a 401 waits for this one, so it must end.
      const res = await fetchWithLimit(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      }, REQUEST_SILENCE_MS)
      if (!res.ok) {
        // Another tab rotated the token meanwhile and stored the new pair: use that.
        const current = getBackendRefreshToken()
        if (current && current !== refreshToken) return true
        endBackendSession()
        return false
      }
      let pair: { access_token: string; refresh_token: string }
      try {
        pair = (await res.json()) as { access_token: string; refresh_token: string }
      } catch {
        return false
      }
      if (!pair?.access_token || !pair?.refresh_token) return false
      setBackendTokens(pair)
      return true
    } catch {
      // Network error: keep the tokens, the next request can try again.
      return false
    } finally {
      refreshInFlight = null
    }
  })()
  return refreshInFlight
}

function applySessionDemoHeaders(headers: Headers): void {
  // Always name the signed-in session. With auth on the backend ignores these headers and
  // uses the JWT; with auth off they are the only identity left once a stored JWT goes
  // stale (e.g. the dev backend restarted with a new random secret). Same person either way.
  const session = loadSession()
  if (session?.role && session?.email) {
    if (!headers.has('X-VetMind-Demo-Role')) headers.set('X-VetMind-Demo-Role', session.role)
    if (!headers.has('X-VetMind-Demo-Subject')) headers.set('X-VetMind-Demo-Subject', session.email)
  }
}

type SlowOption = {
  /** The server works long inside this request (language model, PDF, bulk). */
  slow?: boolean
}

/** Authenticated fetch with one 401→refresh→retry (for binary/PDF/DICOM paths that skip request()). */
export async function fetchWithAuth(path: string, options?: RequestInit & SlowOption): Promise<Response> {
  const { slow, ...init } = options ?? {}
  let sentToken: string | null = null
  const send = async (): Promise<Response> => {
    const headers = new Headers(init.headers)
    const token = getBackendAccessToken()
    sentToken = null
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`)
      sentToken = token
    }
    applySessionDemoHeaders(headers)
    try {
      if (init.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      return await fetchWithLimit(`${API_BASE}${path}`, { ...init, headers }, silenceLimit(init.body, slow))
    } catch (err) {
      throw sendError(err, path, init.method)
    }
  }

  let res = await send()
  const canRefresh =
    res.status === 401 && !path.startsWith('/auth/') && (Boolean(sentToken) || Boolean(getBackendRefreshToken()))
  if (canRefresh) {
    const current = getBackendAccessToken()
    if (sentToken && current && current !== sentToken) {
      res = await send()
    } else if (await refreshBackendSession()) {
      res = await send()
    }
  }
  return res
}

export async function throwIfNotOk(res: Response, fallback: string): Promise<void> {
  if (res.ok) return
  let rawDetail: unknown = res.statusText
  try {
    const body = (await res.json()) as { detail?: unknown }
    if (body.detail !== undefined) rawDetail = body.detail
  } catch {
    try {
      const text = await res.text()
      if (text) rawDetail = text
    } catch {
      /* ignore */
    }
  }
  const parsed = parseApiDetail(rawDetail)
  const requestId = res.headers.get('X-Request-ID') ?? undefined
  let message = parsed.message || res.statusText || fallback
  // Server faults: show a short request number the user can quote when reporting the problem.
  if (res.status >= 500 && requestId && !message.includes(requestId.slice(0, 12))) {
    message = `${message} (İstek no: ${requestId.slice(0, 12)})`
  }
  throw new ApiError({
    status: res.status,
    message,
    code: parsed.code,
    params: parsed.params,
    detail: rawDetail,
    requestId,
  })
}

/** Upload progress callback: bytes sent so far and the request body size. */
export type UploadProgress = (loaded: number, total: number) => void

export type RequestOptions = RequestInit & SlowOption & {
  /** Report body upload progress (FormData only; switches the transport to XHR). */
  onUploadProgress?: UploadProgress
  /** Called with the successful response's headers (e.g. X-Total-Count of a page). */
  onHeaders?: (headers: Headers) => void
}

/** fetch() cannot report upload progress; XHR can. Resolves with a regular Response. */
function xhrSend(url: string, init: RequestOptions, headers: Headers): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(init.method ?? 'GET', url)
    headers.forEach((value, key) => xhr.setRequestHeader(key, value))
    if (init.credentials === 'include') xhr.withCredentials = true
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) init.onUploadProgress?.(e.loaded, e.total)
    }
    xhr.onload = () => {
      const resHeaders = new Headers()
      for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const i = line.indexOf(':')
        if (i > 0) resHeaders.append(line.slice(0, i).trim(), line.slice(i + 1).trim())
      }
      const nullBody = xhr.status === 204 || xhr.status === 304
      resolve(new Response(nullBody ? null : xhr.responseText, { status: xhr.status, statusText: xhr.statusText, headers: resHeaders }))
    }
    xhr.onerror = () => reject(new TypeError('Network request failed'))
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'))
    const signal = init.signal
    if (signal) {
      if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
      signal.addEventListener('abort', () => xhr.abort(), { once: true })
    }
    xhr.send(init.body as XMLHttpRequestBodyInit | null)
  })
}

export async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && init?.body instanceof FormData
  const { onUploadProgress, onHeaders, slow, ...fetchInit } = init ?? {}
  let sentToken: string | null = null

  const send = async (): Promise<Response> => {
    const headers = new Headers(init?.headers)
    if (!isForm && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
    const token = getBackendAccessToken()
    sentToken = null
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`)
      sentToken = token
    }
    // When auth is disabled, attribute support messages to the active demo session.
    applySessionDemoHeaders(headers)
    try {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      if (onUploadProgress && isForm) {
        return await xhrSend(`${API_BASE}${path}`, { ...fetchInit, onUploadProgress }, headers)
      }
      return await fetchWithLimit(`${API_BASE}${path}`, { ...fetchInit, headers }, silenceLimit(init?.body, slow))
    } catch (err) {
      throw sendError(err, path, init?.method)
    }
  }

  let res = await send()
  // Expired / missing access token: renew once with the refresh token and retry.
  const canRefresh =
    res.status === 401 &&
    !path.startsWith('/auth/') &&
    (Boolean(sentToken) || Boolean(getBackendRefreshToken()))
  if (canRefresh) {
    const current = getBackendAccessToken()
    if (sentToken && current && current !== sentToken) {
      // Renewed meanwhile (another request or tab): just retry with the newer token.
      res = await send()
    } else if (await refreshBackendSession()) {
      res = await send()
    }
  }
  if (!res.ok) {
    let rawDetail: unknown = res.statusText
    try {
      const body = (await res.json()) as { detail?: unknown }
      if (body.detail !== undefined) rawDetail = body.detail
    } catch {
      /* ignore */
    }
    const parsed = parseApiDetail(rawDetail)
    throw new ApiError({
      status: res.status,
      message: parsed.message || res.statusText || 'Request failed',
      code: parsed.code,
      params: parsed.params,
      detail: rawDetail,
    })
  }
  onHeaders?.(res.headers)
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T
  }
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ApiError({
      status: res.status,
      message: 'Invalid JSON response from server',
      detail: text.slice(0, 200),
    })
  }
}
