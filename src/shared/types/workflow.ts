export type InfoRequestStatus = 'OPEN' | 'ANSWERED' | 'CLOSED'

export interface BackendInfoRequest {
  request_id: string
  status: InfoRequestStatus
  from_role: string
  from_subject: string
  to_role: string
  body: string
  reply?: string | null
  created_at: string
  answered_at?: string | null
  closed_at?: string | null
}

export interface BackendAttachmentRef {
  attachment_id: string
  kind: 'dicom' | 'document'
  ingest_id: string
  uploaded_by: string
  created_at: string
  label?: string | null
}

export interface BackendClinicalNoteEntry {
  note_id: string
  body: string
  author_subject: string
  author_role: string
  /** Display name at the time of writing (#68); null when only the e-mail was known. */
  author_name?: string | null
  created_at: string
  kind: 'clinical' | 'internal'
}

export interface BackendClinicSummary {
  clinic_id: string
  name?: string | null
  members: number
  active_members: number
  /** Email of a self-registered owner whose new clinic waits for activation. */
  pending_owner?: string | null
}

export interface BackendManagedUser {
  email: string
  role: string
  clinic_id?: string | null
  display_name?: string | null
  active: boolean
  created_at?: string | null
  last_login_at?: string | null
  /** Issue #41. Missing on older backends: treat as verified. */
  email_verified?: boolean
  /** Issue #107: two-step sign-in is on. */
  mfa_enabled?: boolean
  /** Still on the temporary password set by the clinic owner. */
  must_change_password?: boolean
  email_verified_at?: string | null
  /** Radiologist on leave up to and including this day (YYYY-MM-DD). */
  away_until?: string | null
}

export interface BackendClinicStats {
  clinic_id: string
  /** As it appears on reports; empty until the clinic owner enters it. */
  clinic_name?: string | null
  case_count: number
  awaiting_review: number
  approved: number
  pending_submissions: number
  staff: BackendManagedUser[]
}

/** One clinic in the admin's overview; counts and times only. */
export interface ClinicActivity {
  clinic_id: string
  name?: string | null
  owner_name?: string | null
  state: 'quiet' | 'slowing' | 'not_started' | 'active'
  cases_30d: number
  cases_prev_30d: number
  last_case_at?: string | null
  reports_30d: number
  avg_report_hours?: number | null
  on_time_rate?: number | null
}
