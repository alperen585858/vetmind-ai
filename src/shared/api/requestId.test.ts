import { describe, expect, it } from 'vitest'
import { ApiError, throwIfNotOk } from './client'

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

describe('request id on API errors', () => {
  it('adds a short request number to server errors', async () => {
    const res = jsonResponse(
      500,
      { detail: { code: 'internal_error', message: 'Beklenmeyen bir hata oluştu.' } },
      { 'X-Request-ID': '0123456789abcdef0123456789abcdef' },
    )
    const err = (await throwIfNotOk(res, 'x').catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err.requestId).toBe('0123456789abcdef0123456789abcdef')
    expect(err.message).toBe('Beklenmeyen bir hata oluştu. (İstek no: 0123456789ab)')
  })

  it('leaves user errors as they are', async () => {
    const res = jsonResponse(404, { detail: { code: 'not_found', message: 'Vaka bulunamadı.' } }, { 'X-Request-ID': 'abcdefgh1234' })
    const err = (await throwIfNotOk(res, 'x').catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('Vaka bulunamadı.')
    expect(err.requestId).toBe('abcdefgh1234')
  })
})
