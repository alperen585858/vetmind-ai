/**
 * How long a request may stay silent. The clock measures silence, not the whole request: it
 * starts again with every part of the answer, so a large study on a slow line is not cut off.
 */

export const REQUEST_SILENCE_MS = 60_000
/** Work the server does inside the request (language model, PDF, bulk): just past the proxy's
 * own 600 s (docker/api-proxy.conf), so its clearer answer comes first. */
export const SLOW_REQUEST_SILENCE_MS = 660_000
/** fetch() does not say how far a body was sent, so a large one gets the long limit. */
const LARGE_BODY_CHARS = 256 * 1024

/** Answers that carry no body; a new Response refuses one for them, even an empty one. */
const NO_BODY = new Set([204, 205, 304])

export class SilentServerError extends Error {}

/** The limit for a request; undefined for uploads, whose length only the line decides. */
export function silenceLimit(body: unknown, slow?: boolean): number | undefined {
  if (typeof FormData !== 'undefined' && body instanceof FormData) return undefined
  if (slow || (typeof body === 'string' && body.length > LARGE_BODY_CHARS)) return SLOW_REQUEST_SILENCE_MS
  return REQUEST_SILENCE_MS
}

/** fetch() including the body, ended with SilentServerError after ``limitMs`` without data. */
export async function fetchWithLimit(url: string, init: RequestInit, limitMs: number | undefined): Promise<Response> {
  if (limitMs === undefined) return fetch(url, init)
  const control = new AbortController()
  const caller = init.signal
  const onCallerAbort = () => control.abort()
  let silent = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      silent = true
      control.abort()
    }, limitMs)
  }
  caller?.addEventListener('abort', onCallerAbort, { once: true })
  if (caller?.aborted) control.abort()
  heard()
  try {
    const res = await fetch(url, { ...init, signal: control.signal })
    if (!res.body || NO_BODY.has(res.status)) return res
    const parts: BlobPart[] = []
    const reader = res.body.getReader()
    for (;;) {
      heard()
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
    }
    return new Response(new Blob(parts), { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch (err) {
    if (silent) throw new SilentServerError()
    throw err
  } finally {
    clearTimeout(timer)
    caller?.removeEventListener('abort', onCallerAbort)
  }
}
