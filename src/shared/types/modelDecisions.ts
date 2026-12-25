export type DecisionVerdict = 'correct' | 'incorrect' | 'partially_correct' | 'not_assessable'

/** Which reading holds in a conflict between models, in the radiologist's judgement. */
export type ConflictChoice = 'model' | 'none' | 'cannot_tell'

/** One append-only radiologist decision on a model output. Never part of the output itself. */
export interface BackendModelDecision {
  decision_id: string
  thread_id: string
  case_id: string
  job_id: string
  kind: 'finding' | 'missed' | 'conflict'
  runs: { run_id: string; model_id: string; model_version?: string | null }[]
  conflict_key?: string | null
  conflict_choice?: ConflictChoice | null
  right_model_id?: string | null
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
  kind: 'finding' | 'missed' | 'conflict'
  run_id?: string
  conflict_key?: string
  conflict_choice?: ConflictChoice
  right_model_id?: string
  finding_index?: number
  verdict?: DecisionVerdict
  missed?: { description: string; anatomical_location: string }
  missed_by_run_ids?: string[]
  thread_id?: string
  note?: string
  withdraw?: boolean
}

type Verdicts = Partial<Record<DecisionVerdict | 'disputed' | 'undecided', number>>

/** Decisions on one body region or one kind of finding. ``missed`` is null for a kind: a missed finding has no code. */
export interface ModelReviewArea {
  by: 'region' | 'finding'
  name: string
  correct: number
  partially_correct: number
  incorrect: number
  missed: number | null
}

export interface ModelConflictCalls {
  held: number
  not_held: number
  neither: number
  cannot_tell: number
}

/** The model's own output: findings whose reading fields the check uses, and those against their own text. */
export interface ModelSelfCheck {
  cases: number
  with_fields: number
  against_text: number
  cases_against: number
}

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
    /** Radiologist decisions on conflicts this model was part of (counts only). Older backends leave it out. */
    conflicts?: ModelConflictCalls
    /** Older backends leave it out. */
    self_check?: ModelSelfCheck
    correct_share: number | null
    correct_share_ci95: [number, number] | null
    areas?: ModelReviewArea[]
  }[]
  pairs: {
    a: { model_id: string; model_version?: string | null; verdicts: Verdicts; missed_records: number }
    b: { model_id: string; model_version?: string | null; verdicts: Verdicts; missed_records: number }
    source: string
    shared_cases: number
  }[]
}

export interface ModelRegressionCounts {
  cases: number
  points: number
  both_met: number
  both_failed: number
  fixed: number
  regressed: number
}

/** Newest comparison of two model versions on points radiologists decided. Not an accuracy figure. */
export interface ModelRegressionResult {
  file: string
  set: string
  set_sha256: string
  synthetic: boolean
  baseline: string
  candidate: string
  n_cases: number
  coverage: Record<string, number>
  total: ModelRegressionCounts
  splits: { dev: ModelRegressionCounts; test: ModelRegressionCounts }
  agreement: number | null
  needs_code: number
  changes: { case: string; split: 'dev' | 'test'; change: 'fixed' | 'regressed'; basis: string; expected: string; finding_code: string }[]
  regression: boolean
}
