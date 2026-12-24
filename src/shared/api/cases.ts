import { canonicalizeCaseId } from '../lib/caseId'
import type { Species } from '../types'
import type {
  BackendCasePriority,
  BackendAnatomicalRegion,
  BackendCaseModelRuns,
  BackendCaseRecord,
  BackendCaseSummary,
  BackendModality,
  BackendModelDecision,
  BackendPipelineResult,
  BackendScenario,
  BackendSpecies,
  ModelDecisionInput,
  ModelRegressionResult,
  PhantomBenchmarkResult,
  ReadingRulesScorecard,
  ModelReviewSummary,
} from '../types'
import { analyzeCaseAsyncAndWait } from './analysis'
import type { BackendAnalysisJob } from './analysis'
import { request } from './client'

export function toBackendSpecies(species: Species): BackendSpecies {
  if (species === 'Köpek') return 'canine'
  if (species === 'Kedi') return 'feline'
  return 'other'
}

/**
 * Create a synthetic case and run mock analysis synchronously.
 * The analyze endpoint blocks until the pipeline finishes; job_id is a run id, not a queue ticket.
 */
function scenarioRouting(scenario: BackendScenario): {
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
} {
  if (scenario === 'cervical_mri_suspected') return { modality: 'MR', anatomical_region: 'CERVICAL' }
  if (scenario === 'ct_brain_suspected') return { modality: 'CT', anatomical_region: 'BRAIN' }
  if (scenario === 'xr_thorax_suspected') return { modality: 'XR', anatomical_region: 'THORAX' }
  if (scenario === 'document_context' || scenario === 'unsupported') {
    return { modality: 'OTHER', anatomical_region: 'UNKNOWN' }
  }
  return { modality: 'MR', anatomical_region: 'BRAIN' }
}

export async function createAndAnalyzeCase(input: {
  /** Issue #108: existing clinic patient (optional). */
  patientId?: string | null
  patientName: string
  species: Species
  breed: string
  clinicalHistory: string
  scenario: BackendScenario
  patientAgeYears?: number
  priority?: 'normal' | 'high' | 'urgent' | 'stat'
  /** Optional pet-owner name for the vet's records (owners get no account and no email). */
  ownerName?: string
  clinicalHistoryStructured?: {
    complaint?: string
    onset?: string
    course?: string
    medications?: string
    relevant_history?: string
    handoff_notes?: string
    radiologist_questions?: string
    sex?: string
    weight_kg?: number
    neutered?: boolean
    neuro_exam?: Record<string, string | string[] | boolean | number | null>
  }
  /** The vet's own classification, when the scenario alone does not say it (document cases). */
  modality?: BackendModality
  anatomicalRegion?: BackendAnatomicalRegion
  signal?: AbortSignal
  cancelBackendOnAbort?: boolean
}): Promise<BackendPipelineResult> {
  const routed = scenarioRouting(input.scenario)
  const modality = input.modality ?? routed.modality
  const anatomical_region = input.anatomicalRegion ?? routed.anatomical_region
  const created = await request<{ case_id: string }>('/cases', {
    method: 'POST',
    signal: input.signal,
    body: JSON.stringify({
      patient_name: input.patientName,
      species: toBackendSpecies(input.species),
      breed: input.breed || null,
      patient_age_years: input.patientAgeYears ?? null,
      modality,
      anatomical_region,
      clinical_history: input.clinicalHistory || 'Örnek vaka.',
      clinical_history_structured: input.clinicalHistoryStructured ?? null,
      priority: input.priority ?? 'normal',
      scenario: input.scenario,
      referring_clinic: '',
      owner_name: input.ownerName?.trim() || null,
      patient_id: input.patientId || null,
    }),
  })
  return analyzeCaseAsyncAndWait(created.case_id, {
    signal: input.signal,
    cancelBackendOnAbort: input.cancelBackendOnAbort,
  })
}

export async function updateCaseOwner(
  caseId: string,
  payload: { owner_name: string | null },
): Promise<BackendCaseRecord> {
  return request(`/cases/${encodeURIComponent(caseId)}/owner`, {
    method: 'PATCH',
    body: JSON.stringify({ owner_name: payload.owner_name?.trim() || null }),
  })
}

/** Fields of ``PATCH /cases/{id}/patient-info``: only those sent change; ``null`` clears one. */
export type CasePatientInfoPatch = Partial<{
  patient_name: string
  species: 'canine' | 'feline' | 'other'
  breed: string | null
  patient_age_years: number | null
  sex: string | null
  weight_kg: number | null
  neutered: boolean | null
  complaint: string | null
  clinical_history: string | null
  medications: string | null
}>

/** Correct the patient details and history before the specialist decides (clinic side). */
export async function updateCasePatientInfo(caseId: string, patch: CasePatientInfoPatch): Promise<BackendCaseRecord> {
  return request(`/cases/${encodeURIComponent(caseId)}/patient-info`, { method: 'PATCH', body: JSON.stringify(patch) })
}

export type CaseReportViewLink = { token: string; expires_at: number; report_version: number }

/** Share link for the current approved report. The raw token is returned once. */
export async function createCaseReportViewLink(caseId: string): Promise<CaseReportViewLink> {
  return request(`/cases/${encodeURIComponent(caseId)}/report-view-links`, { method: 'POST' })
}

export async function revokeCaseReportViewLinks(caseId: string): Promise<BackendCaseRecord> {
  return request(`/cases/${encodeURIComponent(caseId)}/report-view-links/revoke`, { method: 'POST' })
}

export async function listBackendCases(): Promise<BackendCaseSummary[]> {
  return request<BackendCaseSummary[]>('/cases')
}

export type CaseSort = 'created_desc' | 'created_asc' | 'priority' | 'due'
export type CasePage = { items: BackendCaseSummary[]; total: number }

function pageParams(params: URLSearchParams, page: { limit: number; offset?: number; sort?: CaseSort; q?: string }) {
  params.set('limit', String(page.limit))
  if (page.q) params.set('q', page.q)
  if (page.offset) params.set('offset', String(page.offset))
  if (page.sort) params.set('sort', page.sort)
}

async function requestPage(path: string, signal?: AbortSignal): Promise<CasePage> {
  let total = Number.NaN
  const items = await request<BackendCaseSummary[]>(path, {
    signal,
    onHeaders: (h) => {
      total = Number(h.get('X-Total-Count'))
    },
  })
  return { items, total: Number.isFinite(total) ? total : items.length }
}

/** One page of the visible cases, filtered and sorted on the server. */
export async function pageBackendCases(page: {
  limit: number
  offset?: number
  sort?: CaseSort
  /** Searches every visible case on the server, not only the pages loaded so far (#306). */
  q?: string
  /** Reviewer e-mail (#368). */
  assigned_to?: string
  /** E-mail of the vet who sent the case (#368). */
  submitted_by?: string
  signal?: AbortSignal
}): Promise<CasePage> {
  const params = new URLSearchParams()
  pageParams(params, page)
  if (page.assigned_to) params.set('assigned_to', page.assigned_to)
  if (page.submitted_by) params.set('submitted_by', page.submitted_by)
  return requestPage(`/cases?${params}`, page.signal)
}

/** Permanent delete — administrators only, reason required (e.g. KVKK erasure). */
export async function deleteBackendCase(caseId: string, reason: string): Promise<void> {
  const qs = new URLSearchParams({ reason })
  await request<void>(`/cases/${encodeURIComponent(caseId)}?${qs}`, { slow: true, method: 'DELETE' })
}

/** Cancel a draft that has not reached a radiologist; the record is kept (#78). */
export async function cancelBackendCase(caseId: string, reason: string): Promise<BackendCaseRecord> {
  return request<BackendCaseRecord>(`/cases/${encodeURIComponent(caseId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })
}

/** "Listemden gizle": hide the case from the caller's own lists only. */
export async function hideBackendCase(caseId: string): Promise<void> {
  await request<void>(`/cases/${encodeURIComponent(caseId)}/hide`, { method: 'POST' })
}

export async function listBackendWorklist(filters?: {
  status?: string
  modality?: string
  priority?: string
  assigned_to?: string
  q?: string
  signal?: AbortSignal
}): Promise<BackendCaseSummary[]> {
  const params = new URLSearchParams()
  if (filters?.status) params.set('status', filters.status)
  if (filters?.modality) params.set('modality', filters.modality)
  if (filters?.priority) params.set('priority', filters.priority)
  if (filters?.assigned_to) params.set('assigned_to', filters.assigned_to)
  if (filters?.q) params.set('q', filters.q)
  const qs = params.toString()
  return request<BackendCaseSummary[]>(`/cases/worklist${qs ? `?${qs}` : ''}`, {
    signal: filters?.signal,
  })
}

/** Lifecycle statuses of a case still waiting for its report (all but approved, rejected, cancelled). */
export const AWAITING_REPORT_STATUSES = [
  'created',
  'awaiting_classification_confirmation',
  'analyzing',
  'awaiting_review',
  'manual_review',
  'revision_requested',
  'failed',
] as const

/**
 * Cases waiting for a report that are late or due within 12 hours, least time left first
 * (#368). ``total`` counts every such case, not only this page.
 */
export async function fetchReportsRunningLate(limit: number, signal?: AbortSignal): Promise<CasePage> {
  const params = new URLSearchParams()
  for (const s of AWAITING_REPORT_STATUSES) params.append('status', s)
  params.set('sla', 'true')
  // Time left only, as the strip always sorted; priority does not lift a case above a late one.
  params.set('sort', 'due')
  params.set('limit', String(limit))
  return requestPage(`/cases/worklist?${params}`, signal)
}

export type WorklistCounts = {
  all: number
  urgent: number
  sla: number
  mine: number
  /** Cases whose models disagree; null for a role that may not know. */
  model_conflicts?: number | null
  /** Whole queue, whatever the search. */
  by_modality: Record<string, number>
  /** Whole queue, whatever the search. */
  by_region: Record<string, number>
}

/** Worklist tab counters (#368): ``statuses`` default to the review queue. */
export async function fetchWorklistCounts(
  query: { q?: string; modality?: string; statuses?: string[]; conflict?: boolean },
  signal?: AbortSignal,
): Promise<WorklistCounts> {
  const params = new URLSearchParams()
  for (const s of query.statuses ?? ['awaiting_review']) params.append('status', s)
  if (query.modality) params.set('modality', query.modality)
  if (query.q) params.set('q', query.q)
  if (query.conflict) params.set('model_conflict', 'true')
  return request<WorklistCounts>(`/cases/worklist/counts?${params}`, { signal })
}

export type CaseListCounts = {
  all: number
  in_progress: number
  overdue: number
  approved: number
  failed: number
  cancelled: number
  by_status: Record<string, number>
  experts: { id: string; name?: string | null; count: number }[]
}

/** Case counters over every visible case, counted on the server (#343; dashboards #368). */
export async function fetchCaseListCounts(signal?: AbortSignal): Promise<CaseListCounts> {
  return request<CaseListCounts>('/cases/counts', { signal })
}

/** One person's cases at the clinic; cancelled drafts left out (#368). */
export type TeamServerCounts = { total: number; open: number; overdue: number; due_soon: number; approved: number }

/** Who carries which cases, counted on the server over every visible case (#368). */
export type TeamWorkload = {
  reviewers: (TeamServerCounts & { id: string; name?: string | null; open_cases: BackendCaseSummary[] })[]
  senders: (TeamServerCounts & { email: string; recent: BackendCaseSummary[] })[]
  unassigned_open: number
  unassigned_cases: BackendCaseSummary[]
  overdue: number
}

export async function fetchTeamWorkload(perPerson = 4, signal?: AbortSignal): Promise<TeamWorkload> {
  return request<TeamWorkload>(`/cases/team?per_person=${perPerson}`, { signal })
}

/** What the vet dashboard shows, counted on the server over every visible case (#368). */
export type VetTodoKind = 'failed' | 'messages' | 'report' | 'draft'
export type VetOverview = {
  pipeline: { preparing: number; review: number; ready: number; shared: number }
  species: { dog: number; cat: number; other: number }
  todo_counts: Partial<Record<VetTodoKind, number>>
  todo_total: number
  todos: { kind: VetTodoKind; case: BackendCaseSummary }[]
  /** With the AI or a radiologist, least time left first. */
  on_the_way: BackendCaseSummary[]
  /** Oldest first; ``start`` is the week's Monday (YYYY-MM-DD) in the viewer's calendar. */
  weeks: { start: string; count: number }[]
  recent: BackendCaseSummary[]
}

export async function fetchVetOverview(signal?: AbortSignal): Promise<VetOverview> {
  const params = new URLSearchParams({ utc_offset_minutes: String(-new Date().getTimezoneOffset()) })
  return request<VetOverview>(`/cases/overview?${params}`, { signal })
}

/** One day of the dashboards' chart, in the viewer's calendar (#368). */
export type CaseTrendDay = { day: string; created: number; approved: number; in_review: number }

export async function fetchCaseTrend(days = 7, signal?: AbortSignal): Promise<CaseTrendDay[]> {
  const params = new URLSearchParams({ days: String(days), utc_offset_minutes: String(-new Date().getTimezoneOffset()) })
  return request<CaseTrendDay[]>(`/cases/trend?${params}`, { signal })
}

export async function getClinicDashboard(filters?: {
  status?: string
  q?: string
}): Promise<import('../types').ClinicDashboardStats> {
  const params = new URLSearchParams()
  if (filters?.status) params.set('status', filters.status)
  if (filters?.q) params.set('q', filters.q)
  const qs = params.toString()
  return request(`/cases/dashboard${qs ? `?${qs}` : ''}`)
}

export async function getBackendCase(caseId: string, signal?: AbortSignal): Promise<BackendCaseRecord> {
  const id = canonicalizeCaseId(caseId)
  return request<BackendCaseRecord>(`/cases/${id}`, { signal })
}

export async function listCaseActivity(caseId: string) {
  return request<Array<{ event_id: string; kind: string; actor_subject: string; at: string; detail?: string | null }>>(
    `/cases/${caseId}/activity`,
  )
}

export function updateDocumentClassification(caseId: string, modality: BackendModality, region: BackendAnatomicalRegion): Promise<BackendCaseRecord> {
  return request(`/cases/${encodeURIComponent(caseId)}/classification`, {
    method: 'PATCH', body: JSON.stringify({ modality, anatomical_region: region }),
  })
}

/** Correct a sent imaging case's modality/region; the old AI result goes and a new analysis is queued. */
export function correctImagingClassification(
  caseId: string,
  modality: BackendModality,
  region: BackendAnatomicalRegion,
  reason: string,
): Promise<BackendAnalysisJob> {
  return request(`/cases/${encodeURIComponent(caseId)}/classification/correct`, {
    method: 'POST', body: JSON.stringify({ modality, anatomical_region: region, reason }),
  })
}

/** Original output of every model per analysis, newest first (radiologist / admin only). */
export async function fetchCaseModelRuns(caseId: string, signal?: AbortSignal): Promise<BackendCaseModelRuns[]> {
  return request<BackendCaseModelRuns[]>(`/cases/${encodeURIComponent(canonicalizeCaseId(caseId))}/model-runs`, { signal })
}

const decisionsPath = (caseId: string) => `/cases/${encodeURIComponent(canonicalizeCaseId(caseId))}/model-decisions`

/** Full history of radiologist decisions, oldest first (radiologist / admin only). */
export async function fetchModelDecisions(caseId: string, signal?: AbortSignal): Promise<BackendModelDecision[]> {
  return request<BackendModelDecision[]>(decisionsPath(caseId), { signal })
}

export async function addModelDecision(caseId: string, body: ModelDecisionInput): Promise<BackendModelDecision> {
  return request<BackendModelDecision>(decisionsPath(caseId), { method: 'POST', body: JSON.stringify(body) })
}

/** Per-model counts from radiologist decisions (admin only). */
export async function fetchModelReviewSummary(signal?: AbortSignal): Promise<ModelReviewSummary> {
  return request<ModelReviewSummary>('/models/review-summary', { signal })
}

/** Newest old-versus-new model comparison (admin only); null when none was run yet (204). */
export async function fetchLatestModelRegression(signal?: AbortSignal): Promise<ModelRegressionResult | null> {
  return (await request<ModelRegressionResult | undefined>('/models/regression/latest', { signal })) ?? null
}

/** Newest comparison of the vision models on drawn phantoms (admin only); null before the first run (204). */
export async function fetchLatestPhantomBenchmark(signal?: AbortSignal): Promise<PhantomBenchmarkResult | null> {
  return (await request<PhantomBenchmarkResult | undefined>('/models/phantom-benchmark/latest', { signal })) ?? null
}

/** Newest scorecard of the slice-reading rules on the synthetic sentence set; null before the first one. */
export async function fetchLatestReadingRulesScorecard(signal?: AbortSignal): Promise<ReadingRulesScorecard | null> {
  return (await request<ReadingRulesScorecard | undefined>('/models/reading-rules/latest', { signal })) ?? null
}

/** Radiologists who may take this case (active, same clinic), with their open case counts. */
export async function getAssignableReviewers(
  caseId: string,
): Promise<{ email: string; display_name?: string | null; clinic_id?: string | null; open_cases: number; away_until?: string | null }[]> {
  return request(`/cases/${encodeURIComponent(caseId)}/assignable-reviewers`)
}

/** Give an open case to another radiologist; the reason goes to the case history. */
export async function reassignCase(caseId: string, reviewerId: string, reason?: string): Promise<BackendCaseRecord> {
  return request(`/cases/${encodeURIComponent(caseId)}/reassign`, {
    method: 'POST',
    body: JSON.stringify({ reviewer_id: reviewerId, reason: reason?.trim() || null }),
  })
}

/** How long reports of this kind of priority took lately; null when too few to say. */
export interface UsualReportTime {
  reports: number
  usual_hours: number
  most_hours: number
}

export async function getUsualReportTime(priority: BackendCasePriority, signal?: AbortSignal): Promise<UsualReportTime | null> {
  return request(`/cases/usual-report-time?priority=${encodeURIComponent(priority)}`, { signal })
}
