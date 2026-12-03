export type DecisionVerdict = 'correct' | 'incorrect' | 'partially_correct' | 'not_assessable'

/** One append-only radiologist decision on a model output. Never part of the output itself. */
export interface BackendModelDecision {
  decision_id: string
  thread_id: string
  case_id: string
  job_id: string
  kind: 'finding' | 'missed'
  runs: { run_id: string; model_id: string; model_version?: string | null }[]
  finding_index?: number | null
  verdict?: DecisionVerdict | null
  missed?: { description: string; anatomical_location: string } | null
  note: string
  withdrawn: boolean
  replaces?: string | null
  reviewer_id: string
  created_at: string
  mine: boolean
}

export interface ModelDecisionInput {
  job_id: string
  kind: 'finding' | 'missed'
  run_id?: string
  finding_index?: number
  verdict?: DecisionVerdict
  missed?: { description: string; anatomical_location: string }
  missed_by_run_ids?: string[]
  thread_id?: string
  note?: string
  withdraw?: boolean
}

type Verdicts = Partial<Record<DecisionVerdict | 'disputed' | 'undecided', number>>

export interface ModelReviewSummary {
  min_decided_for_rate: number
  min_cases_for_rate: number
  models: {
    model_id: string
    model_version?: string | null
    source: string
    outcomes: Record<string, number>
    median_duration_ms: number | null
    reviewed_cases: number
    fully_reviewed_cases: number
    reviewers: number
    verdicts: Verdicts
    missed_records: number
    correct_share: number | null
    correct_share_ci95: [number, number] | null
  }[]
  pairs: {
    a: { model_id: string; model_version?: string | null; verdicts: Verdicts; missed_records: number }
    b: { model_id: string; model_version?: string | null; verdicts: Verdicts; missed_records: number }
    source: string
    shared_cases: number
  }[]
}
