import { fetchWithAuth, request, throwIfNotOk } from './client'

// --- Phase 14 role workflows ---

export async function appendCaseClinicalNote(caseId: string, body: string) {
  return request<import('../types').BackendCaseRecord>(`/cases/${caseId}/clinical-notes`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export async function appendCaseInternalNote(caseId: string, body: string) {
  return request<import('../types').BackendCaseRecord>(`/cases/${caseId}/internal-notes`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export async function createCaseInfoRequest(
  caseId: string,
  payload: { body: string; to_role?: 'vet' | 'expert' },
) {
  return request<import('../types').BackendCaseRecord>(`/cases/${caseId}/info-requests`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function replyCaseInfoRequest(caseId: string, requestId: string, reply: string) {
  return request<import('../types').BackendCaseRecord>(
    `/cases/${caseId}/info-requests/${requestId}/reply`,
    { method: 'POST', body: JSON.stringify({ reply }) },
  )
}

export async function closeCaseInfoRequest(caseId: string, requestId: string) {
  return request<import('../types').BackendCaseRecord>(
    `/cases/${caseId}/info-requests/${requestId}/close`,
    { method: 'POST' },
  )
}

export async function attachCaseDocument(caseId: string, ingestId: string) {
  return request<import('../types').BackendCaseRecord>(`/cases/${caseId}/documents`, {
    method: 'POST',
    body: JSON.stringify({ ingest_id: ingestId }),
  })
}

export async function getClinicStats() {
  return request<import('../types').BackendClinicStats>('/clinic/stats')
}

/** Clinic owner adds a vet or radiologist to their own clinic. */
export async function addClinicStaff(payload: {
  display_name: string
  email: string
  role: 'vet' | 'expert'
  password: string
}) {
  return request<import('../types').BackendManagedUser>('/clinic/staff', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/** Clinic owner removes a vet or radiologist: the account is closed, cases and reports stay. */
export async function removeClinicStaff(email: string) {
  return request<import('../types').BackendManagedUser>(`/clinic/staff/${encodeURIComponent(email)}`, {
    method: 'DELETE',
  })
}

/** Clinic owner reminds the radiologist assigned to an open case (at most once an hour). */
export async function remindReviewer(caseId: string, note?: string) {
  return request<{ case_id: string; sent_at: string }>(`/cases/${encodeURIComponent(caseId)}/remind`, {
    method: 'POST',
    body: JSON.stringify(note ? { note } : {}),
  })
}

export type ClinicPeriodStats = {
  cases_created: number
  reports_approved: number
  avg_report_hours: number | null
  on_time_rate: number | null
}

export type RadiologistPerformance = {
  subject: string
  display_name: string
  approved_30d: number
  avg_report_hours: number | null
  on_time_rate: number | null
  open_cases: number
  overdue_cases: number
  /** Reports approved on each of the last 14 days, oldest first. */
  daily_approved: number[]
  /** Second reads of this radiologist's reports finished in the last 90 days. */
  peer_reviewed_90d?: number
  peer_minor_90d?: number
  peer_major_90d?: number
}

/** Critical results and follow-up studies: how reliably the clinic closes the loop. */
export type ClinicCareQuality = {
  critical_30d: number
  critical_open: number
  critical_ack_median_minutes: number | null
  follow_ups_open: number
  follow_ups_overdue: number
  follow_ups_due_90d: number
  follow_ups_done_90d: number
  follow_ups_dismissed_90d: number
}

export type ClinicInsights = {
  clinic_id: string
  generated_at: string
  weekly: { this_week: ClinicPeriodStats; last_week: ClinicPeriodStats }
  radiologists: RadiologistPerformance[]
  care?: ClinicCareQuality
}

/** Clinic owner: the name new reports carry; empty removes it. */
export async function setClinicName(name: string) {
  return request<{ name?: string | null }>('/clinic/name', { method: 'PUT', body: JSON.stringify({ name }) })
}

/** Clinic owner: weekly summary and radiologist performance. */
export async function getClinicInsights() {
  return request<ClinicInsights>('/clinic/insights')
}

/** Clinic owner: one calendar month (YYYY-MM) as an Excel-friendly CSV, counts only. */
export async function downloadMonthlyReportCsv(month: string): Promise<Blob> {
  const res = await fetchWithAuth(`/clinic/monthly-report?month=${encodeURIComponent(month)}&format=csv`, { slow: true })
  await throwIfNotOk(res, 'Monthly report failed')
  return res.blob()
}

export interface OwnLeave {
  /** Last day away (YYYY-MM-DD); null: not on leave. */
  away_until: string | null
  /** Shared demo accounts cannot change it. */
  locked: boolean
}

/** Radiologist: their own leave. Automatic assignment skips them until it ends. */
export async function getOwnLeave() {
  return request<OwnLeave>('/me/leave')
}

export async function saveOwnLeave(awayUntil: string | null) {
  return request<OwnLeave>('/me/leave', { method: 'PUT', body: JSON.stringify({ away_until: awayUntil }) })
}

/** Clinic owner: correct a member's name or switch vet <-> radiologist. */
export async function updateClinicStaff(email: string, payload: { display_name?: string; role?: 'vet' | 'expert'; away_until?: string | null }) {
  return request<import('../types').BackendManagedUser>(`/clinic/staff/${encodeURIComponent(email)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

/** Clinic owner: single-use password reset link for a team member (nothing is emailed). */
export async function clinicStaffResetLink(email: string) {
  return request<{ email: string; link: string; expires_in: number }>(
    `/clinic/staff/${encodeURIComponent(email)}/reset-link`,
    { method: 'POST' },
  )
}

export type BillingPriority = 'normal' | 'high' | 'urgent' | 'stat'

export interface BillingPriceList {
  currency: string
  base: Partial<Record<string, number>>
  surcharge: Partial<Record<BillingPriority, number>>
}

export interface BillingStatementLine {
  modality: string
  priority: BillingPriority
  reports: number
  unit_price: number
  amount: number
}

export interface BillingStatement {
  month: string
  clinic_id: string
  clinic_name?: string | null
  currency: string
  generated_at: string
  lines: BillingStatementLine[]
  reports: number
  total: number
  /** Reports whose line has no price in the price list yet. */
  unpriced_reports: number
}

function billingPath(month: string, clinicId?: string, csv = false): string {
  const q = new URLSearchParams({ month })
  if (csv) q.set('format', 'csv')
  if (clinicId) q.set('clinic_id', clinicId)
  return `${clinicId ? '/admin' : '/clinic'}/billing/statement?${q}`
}

/** One month's statement: the owner's own clinic, or (admin) the clinic given. */
export async function getBillingStatement(month: string, clinicId?: string) {
  return request<BillingStatement>(billingPath(month, clinicId))
}

export async function downloadBillingStatementCsv(month: string, clinicId?: string): Promise<Blob> {
  const res = await fetchWithAuth(billingPath(month, clinicId, true), { slow: true })
  await throwIfNotOk(res, 'Billing statement failed')
  return res.blob()
}

export async function getBillingPrices() {
  return request<BillingPriceList>('/admin/billing/prices')
}

export async function saveBillingPrices(prices: BillingPriceList) {
  return request<BillingPriceList>('/admin/billing/prices', { method: 'PUT', body: JSON.stringify(prices) })
}
