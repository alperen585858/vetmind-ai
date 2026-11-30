import { request } from './client'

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
