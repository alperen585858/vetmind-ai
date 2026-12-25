/** GET /models/phantom-benchmark/latest (backend/app/evaluation/phantom_benchmark.py PhantomBenchmarkView). */

export type PhantomAspectOutcome = 'correct' | 'wrong' | 'mixed' | 'mirrored' | 'silent'
export type PhantomLesionOutcome = 'correct_side' | 'mirrored' | 'no_side' | 'missed' | 'false_lesion' | 'none'

export interface PhantomAspectTally {
  correct: number
  wrong: number
  mixed: number
  mirrored: number
  silent: number
}

export interface PhantomModelSummary {
  batches: number
  answered: number
  empty: number
  failed: number
  timed_out: number
  first_batch_s: number | null
  batch_median_s: number | null
  aspects: Record<string, PhantomAspectTally>
  total: PhantomAspectTally
  lesions: {
    expected: number
    correct_side: number
    mirrored: number
    no_side: number
    missed: number
    located: number
    false_lesion: number
  }
  normal_case_findings: number
  noticed_synthetic_cases: number
  declined_cases: number
  accuracy: number | null
  contradictions: number
  /** Readings the model gave as fixed fields (prompt v6 on); absent in older runs. */
  fields?: PhantomAspectTally
  field_accuracy?: number | null
  field_text_disagree?: number
}

export interface PhantomCaseView {
  case_id: string
  aspects: Record<string, { expected: string; readings: string[]; outcome: PhantomAspectOutcome }>
  lesion: { expected: string | null; outcome: PhantomLesionOutcome; located: boolean }
  findings: number
  noticed_synthetic: boolean
  declined: boolean
}

export interface PhantomBenchmarkResult {
  file: string
  created_at: string
  provider: string
  label: string
  prompt_version: string
  slices: number
  images_per_batch: number
  disclaimer_tr: string
  disclaimer_en: string
  cases: { case_id: string; title_tr: string; title_en: string; truth: Record<string, string>; lesion_side: string | null }[]
  models: { model: string; measured_at?: string; setup?: string; summary: PhantomModelSummary; cases: PhantomCaseView[] }[]
}
