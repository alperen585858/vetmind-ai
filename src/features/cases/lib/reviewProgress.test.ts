import { describe, expect, it } from 'vitest'
import tr from '../../../i18n/tr.json'
import en from '../../../i18n/en.json'
import { statusSentenceKey } from './reviewProgress'

describe('statusSentenceKey', () => {
  it('says the case still waits in line when no specialist has started', () => {
    expect(statusSentenceKey({ status: 'uzman_incelemesinde' })).toBe('uzman_incelemesinde_queued')
    expect(statusSentenceKey({ status: 'manuel_inceleme' })).toBe('manuel_inceleme_queued')
  })

  it('says the specialist is on it once the review started', () => {
    const at = '2026-12-21T10:00:00Z'
    expect(statusSentenceKey({ status: 'uzman_incelemesinde', reviewStartedAt: at })).toBe('uzman_incelemesinde_started')
    expect(statusSentenceKey({ status: 'manuel_inceleme', reviewStartedAt: at })).toBe('manuel_inceleme_started')
  })

  it('keeps the plain status for every other state', () => {
    expect(statusSentenceKey({ status: 'onaylandi', reviewStartedAt: '2026-12-21T10:00:00Z' })).toBe('onaylandi')
    expect(statusSentenceKey({ status: 'isleniyor' })).toBe('isleniyor')
  })

  it('has a text in both languages for every new key', () => {
    for (const key of ['uzman_incelemesinde_queued', 'uzman_incelemesinde_started', 'manuel_inceleme_queued', 'manuel_inceleme_started']) {
      expect((tr.caseStatusCard.now as Record<string, string>)[key]).toBeTruthy()
      expect((en.caseStatusCard.now as Record<string, string>)[key]).toBeTruthy()
    }
  })
})
