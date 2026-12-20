import { describe, expect, it } from 'vitest'
import { waitingText } from './vetDashboardStats'

describe('waitingText', () => {
  it('names the radiologist only when one has the case', () => {
    expect(waitingText({ status: 'uzman_incelemesinde', assignedReviewerId: 'r@x.test' })).toEqual({ key: 'dashboard.onTheWayReading', reader: true })
    expect(waitingText({ status: 'uzman_incelemesinde' })).toEqual({ key: 'dashboard.onTheWayWaiting', reader: false })
  })
  it('says when the AI has it or the report is being corrected', () => {
    expect(waitingText({ status: 'ai_analizi' }).key).toBe('dashboard.onTheWayAi')
    expect(waitingText({ status: 'revizyon', assignedReviewerId: 'r@x.test' }).key).toBe('dashboard.onTheWayRevision')
  })
})
