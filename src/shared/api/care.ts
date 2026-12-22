import type { BackendAnatomicalRegion, BackendCaseRecord, BackendModality, BackendSpecies, OutcomeMatch, OutcomeSource } from '../types'
import { request } from './client'

/** Critical results the clinic has not confirmed yet and open follow-up studies. */

export interface CareCriticalItem {
  case_id: string
  patient_name: string
  species: BackendSpecies
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  note: string
  flagged_by: string
  flagged_at: string
}

export type FollowUpState = 'overdue' | 'due_soon' | 'scheduled'

export interface CareFollowUpItem {
  case_id: string
  patient_name: string
  patient_id?: string | null
  species: BackendSpecies
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  due_date: string
  weeks: number
  reason?: string | null
  set_by: string
  state: FollowUpState
  days_left: number
}

export interface CareOverview {
  critical: CareCriticalItem[]
  follow_ups: CareFollowUpItem[]
}

export async function getCareOverview(opts?: { signal?: AbortSignal }): Promise<CareOverview> {
  return request('/care/overview', { signal: opts?.signal })
}

export async function acknowledgeCritical(caseId: string): Promise<BackendCaseRecord> {
  return request(`/care/cases/${encodeURIComponent(caseId)}/critical/ack`, { method: 'POST' })
}

export async function withdrawCritical(caseId: string, reason: string): Promise<BackendCaseRecord> {
  return request(`/care/cases/${encodeURIComponent(caseId)}/critical/withdraw`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason.trim() }),
  })
}

export async function dismissFollowUp(caseId: string, reason?: string): Promise<BackendCaseRecord> {
  return request(`/care/cases/${encodeURIComponent(caseId)}/follow-up/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason?.trim() || null }),
  })
}

export async function reopenFollowUp(caseId: string): Promise<BackendCaseRecord> {
  return request(`/care/cases/${encodeURIComponent(caseId)}/follow-up/reopen`, { method: 'POST' })
}

/** Clinic: what surgery, pathology or the course showed. Saving again replaces it. */
export async function recordOutcome(
  caseId: string,
  outcome: { source: OutcomeSource; match: OutcomeMatch; note: string },
): Promise<BackendCaseRecord> {
  return request(`/care/cases/${encodeURIComponent(caseId)}/outcome`, { method: 'PUT', body: JSON.stringify(outcome) })
}
