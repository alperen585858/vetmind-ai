import type { BackendFindings } from './findings'

export type ModelRunOutcome =
  | 'findings'
  | 'no_findings'
  | 'inconclusive'
  | 'unsupported'
  | 'failed'
  | 'timed_out'
  | 'not_run'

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
}

export interface BackendModelRunConflict {
  conflict_id: string
  members: { model_id: string; finding_id: string }[]
  reason_codes: string[]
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
  runs: BackendModelRun[]
  conflicts: BackendModelRunConflict[]
  matches?: BackendModelRunMatch[]
  doubts?: BackendModelRunDoubt[]
}
