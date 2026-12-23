import type { BackendFindings } from './findings'

export type ModelRunOutcome =
  | 'findings'
  | 'no_findings'
  | 'inconclusive'
  | 'unsupported'
  | 'failed'
  | 'timed_out'
  | 'not_run'

export interface BackendTraceFrame {
  outcome: 'sent' | 'held_text' | 'unreadable' | 'not_sent'
  image?: number | null
  series_instance_uid?: string | null
  series_label?: string | null
  sop_instance_uid?: string | null
  instance_number?: number | null
  frame_index: number
}

export interface BackendTraceFinding {
  finding_code: string
  image?: number | null
  slice_link: 'named' | 'unnamed' | 'unknown_image'
  from_checklist: boolean
  /** Place in the run's `output.findings`; null when it became a technique note. */
  output_index?: number | null
  description?: string | null
}

export interface BackendTraceBatch {
  number: number
  outcome: 'read' | 'failed' | 'no_images' | 'not_sent'
  error?: 'timeout' | 'quota' | 'unreadable_answer' | 'other' | null
  chat_model?: string | null
  asked: number
  frames: BackendTraceFrame[]
  findings: BackendTraceFinding[]
}

/** Which slices went to the model and what each group of slices answered. */
export interface BackendReadingTrace {
  batches: BackendTraceBatch[]
}

/** What one model returned in one analysis. Never changed by fusion or expert review. */
export interface BackendModelRun {
  run_id: string
  model_id: string
  model_version?: string | null
  declared_source_kind?: string | null
  source_kind?: string | null
  outcome: ModelRunOutcome
  execution_status?: string | null
  not_run_reason?: string | null
  error?: { code: string; error_type?: string | null } | null
  started_at?: string | null
  completed_at?: string | null
  duration_ms?: number | null
  output?: BackendFindings | null
  /** Null for models that keep no such record and for older analyses. */
  reading_trace?: BackendReadingTrace | null
}

export interface BackendModelRunConflict {
  conflict_id: string
  members: { model_id: string; finding_id: string }[]
  reason_codes: string[]
}

/** One conflict row as the Models tab shows it; ``key`` is fixed for the same stored findings. */
export interface BackendModelConflictRow {
  key: string
  members: { model_id: string; finding_id: string }[]
  reason_codes: string[]
  /** A reviewer has a current decision on this row. */
  resolved: boolean
}

/** Findings of different models that seem to say the same in other words. */
export interface BackendModelRunMatch {
  members: { model_id: string; finding_id: string }[]
}

/** Same code and location text, but the descriptions may not say the same. */
export interface BackendModelRunDoubt {
  members: { model_id: string; finding_id: string }[]
  reason_codes: string[]
}

export interface BackendCaseModelRuns {
  job_id: string
  started_at?: string | null
  completed_at?: string | null
  job_status: string
  is_latest: boolean
  /** The analysis the draft rests on: approval waits on its conflicts. Older backends leave it out. */
  is_report_source?: boolean
  runs: BackendModelRun[]
  conflicts: BackendModelRunConflict[]
  /** Older backends leave it out. */
  conflict_rows?: BackendModelConflictRow[]
  matches?: BackendModelRunMatch[]
  doubts?: BackendModelRunDoubt[]
}
