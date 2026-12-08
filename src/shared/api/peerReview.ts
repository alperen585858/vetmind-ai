import type { BackendAnatomicalRegion, BackendCaseRecord, BackendModality, BackendSpecies } from '../types'
import { request } from './client'

/** Peer review (ikinci okuma): radiologist QA on approved reports. Never shown to vets. */

export type PeerReviewScore = 'agree' | 'minor' | 'major'

export const PEER_REVIEW_RATES = [0, 5, 10, 20, 50, 100] as const

export interface PeerReviewQueueItem {
  case_id: string
  patient_name: string
  species: BackendSpecies
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  report_version: number
  original_reviewer_id?: string | null
  source: 'sampled' | 'requested'
  assigned_at: string
}

export async function getPeerReviewPolicy(): Promise<{ rate_percent: number }> {
  return request('/peer-review/policy')
}

export async function savePeerReviewPolicy(rate_percent: number): Promise<{ rate_percent: number }> {
  return request('/peer-review/policy', { method: 'PUT', body: JSON.stringify({ rate_percent }) })
}

export async function getPeerReviewQueue(opts?: { signal?: AbortSignal }): Promise<PeerReviewQueueItem[]> {
  return request('/peer-review/queue', { signal: opts?.signal })
}

export async function requestPeerReview(caseId: string): Promise<BackendCaseRecord> {
  return request(`/peer-review/cases/${encodeURIComponent(caseId)}/request`, { method: 'POST', body: '{}' })
}

export async function submitPeerReview(caseId: string, score: PeerReviewScore, comment: string): Promise<BackendCaseRecord> {
  return request(`/peer-review/cases/${encodeURIComponent(caseId)}`, {
    method: 'POST',
    body: JSON.stringify({ score, comment: comment.trim() || null }),
  })
}

export type PeerReviewResult = PeerReviewQueueItem & {
  reviewer_id: string
  score: PeerReviewScore
  comment?: string | null
  completed_at: string
}

/** Clinic manager: finished second reads that found a difference, optionally for one radiologist. */
export async function getPeerReviewResults(radiologist?: string): Promise<PeerReviewResult[]> {
  const q = radiologist ? `?radiologist=${encodeURIComponent(radiologist)}` : ''
  return request(`/peer-review/results${q}`)
}
