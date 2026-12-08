import { describe, expect, it } from 'vitest'
import type { BackendPeerReview } from '../../shared/types'
import { peerAgreement, peerReviewView } from './peerReviewLib'

const open: BackendPeerReview = {
  reviewer_id: 'Second@clinic.test',
  report_version: 1,
  source: 'sampled',
  assigned_at: '2026-12-08T10:00:00Z',
}

describe('peer review helpers', () => {
  it('computes agreement over finished second reads', () => {
    expect(peerAgreement(0, 0, 0)).toBeNull()
    expect(peerAgreement(10, 1, 1)).toBe(0.8)
  })

  it('shows the scoring form only to the assigned second reader', () => {
    expect(peerReviewView({ peerReview: open, role: 'expert', me: 'second@clinic.test', approved: true })).toBe('score')
    expect(peerReviewView({ peerReview: open, role: 'expert', me: 'first@clinic.test', approved: true })).toBe('waiting')
    expect(peerReviewView({ peerReview: open, role: 'clinic_owner', me: 'o@clinic.test', approved: true })).toBe('waiting')
  })

  it('never shows anything to the referring vet', () => {
    expect(peerReviewView({ peerReview: open, role: 'vet', me: 'second@clinic.test', approved: true })).toBe('none')
    expect(peerReviewView({ peerReview: null, role: 'vet', me: 'v', approved: true })).toBe('none')
  })

  it('offers the manager a second read only on approved reports', () => {
    expect(peerReviewView({ peerReview: null, role: 'clinic_owner', me: 'o', approved: true })).toBe('request')
    expect(peerReviewView({ peerReview: null, role: 'clinic_owner', me: 'o', approved: false })).toBe('none')
    expect(peerReviewView({ peerReview: null, role: 'expert', me: 'e', approved: true })).toBe('none')
    const done = { ...open, score: 'agree' as const, completed_at: '2026-12-08T11:00:00Z' }
    expect(peerReviewView({ peerReview: done, role: 'expert', me: 'x', approved: true })).toBe('result')
  })
})
