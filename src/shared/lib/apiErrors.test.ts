import { beforeAll, describe, expect, it } from 'vitest'
import { createTranslator, loadLocale } from '../../i18n'
import { ApiError } from '../api'
import { presentApiError, taskErrorMessage, userErrorMessage } from './apiErrors'

beforeAll(() => loadLocale('en'))

describe('presentApiError', () => {
  const tTr = createTranslator('tr')
  const tEn = createTranslator('en')

  it('maps invalid_credentials code to Turkish', () => {
    const err = new ApiError({
      status: 401,
      code: 'invalid_credentials',
      message: 'Invalid email or password.',
    })
    const presented = presentApiError(err, tTr)
    expect(presented.message).toBe('E-posta veya şifre hatalı.')
    expect(presented.technical).toBe('Invalid email or password.')
  })

  it('maps rate_limited with minutes param', () => {
    const err = new ApiError({
      status: 429,
      code: 'rate_limited',
      message: 'Too many attempts. Try again in 15 min.',
      params: { minutes: 15 },
    })
    expect(presentApiError(err, tTr).message).toContain('15')
    expect(presentApiError(err, tEn).message).toContain('15')
  })

  it('shows the rate limit text for the AI chat limit and the upload limits with their numbers', () => {
    const chat = new ApiError({ status: 429, code: 'ai_chat_rate_limited', message: 'x', params: { minutes: 4 } })
    expect(presentApiError(chat, tTr).message).toBe('Çok fazla deneme yapıldı. 4 dakika sonra tekrar deneyin.')
    const big = new ApiError({ status: 413, code: 'upload_file_too_large', message: 'x', params: { limit_mb: 64 } })
    expect(presentApiError(big, tTr).message).toContain('64 MB')
    const many = new ApiError({ status: 413, code: 'upload_too_many_files', message: 'x', params: { max_files: 20 } })
    expect(presentApiError(many, tEn).message).toContain('20')
  })

  it('infers code from legacy English message', () => {
    const presented = presentApiError(new Error('Invalid email or password.'), tTr)
    expect(presented.code).toBe('invalid_credentials')
    expect(presented.message).toBe('E-posta veya şifre hatalı.')
  })

  it('uses generic message for unknown English detail', () => {
    const presented = presentApiError(new Error('Some obscure backend failure XYZ'), tTr)
    expect(presented.message).toBe(tTr('apiErrors.unexpected'))
    expect(presented.technical).toContain('XYZ')
    expect(userErrorMessage(new Error('Some obscure backend failure XYZ'), tTr)).toContain('XYZ')
  })
})

describe('taskErrorMessage', () => {
  it('asks for a region in the language of the screen instead of the server text', () => {
    const raw = 'Confirmed anatomical region must be BRAIN, CERVICAL, THORAX or THORACOLUMBAR for automated routing.'
    expect(taskErrorMessage(raw, createTranslator('tr'))).toMatch(/^Lütfen bölge seçin\./)
    expect(taskErrorMessage(raw, createTranslator('en'))).toMatch(/^Please choose a region\./)
  })

  it('keeps a text it does not know', () => {
    expect(taskErrorMessage('All uploaded files failed DICOM parsing.', createTranslator('tr'))).toBe('All uploaded files failed DICOM parsing.')
  })
})
