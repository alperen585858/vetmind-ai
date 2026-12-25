import type { PhantomBenchmarkResult, PhantomCaseView, PhantomModelSummary } from '../../../shared/types'

export type PhantomRowStatus = 'ok' | 'partial' | 'declined' | 'failed'

export interface PhantomRow {
  model: string
  correct: number
  graded: number
  accuracy: number | null
  contradictions: number
  mirrored: number
  silent: number
  lesionRight: number
  lesionExpected: number
  located: number
  falseLesions: number
  normalFindings: number
  noticedSynthetic: number
  declined: number
  failures: number
  timedOut: number
  firstS: number | null
  medianS: number | null
  /** Readings given as fields: right / graded, and how often a field said the opposite of its own text. */
  fieldCorrect: number
  fieldGraded: number
  fieldAccuracy: number | null
  fieldTextDisagree: number
  status: PhantomRowStatus
  /** Reads the phantoms best, clearly ahead of the next model; never for a model that failed or declined. */
  best: boolean
}

function status(s: PhantomModelSummary, cases: number): PhantomRowStatus {
  if (s.answered === 0) return 'failed'
  if (cases > 0 && s.declined_cases >= cases) return 'declined'
  if (s.failed + s.empty + s.timed_out > 0) return 'partial'
  return 'ok'
}

function row(model: string, s: PhantomModelSummary, cases: number): PhantomRow {
  const graded = s.total.correct + s.total.wrong + s.total.mixed + s.total.mirrored + s.total.silent
  const f = s.fields
  const fieldGraded = f ? f.correct + f.wrong + f.mixed + f.mirrored + f.silent : 0
  return {
    model,
    correct: s.total.correct,
    graded,
    accuracy: s.accuracy,
    contradictions: s.contradictions,
    mirrored: s.total.mirrored + s.lesions.mirrored,
    silent: s.total.silent,
    lesionRight: s.lesions.correct_side,
    lesionExpected: s.lesions.expected,
    located: s.lesions.located,
    falseLesions: s.lesions.false_lesion,
    normalFindings: s.normal_case_findings,
    noticedSynthetic: s.noticed_synthetic_cases,
    declined: s.declined_cases,
    failures: s.failed + s.empty,
    timedOut: s.timed_out,
    firstS: s.first_batch_s,
    medianS: s.batch_median_s,
    fieldCorrect: f?.correct ?? 0,
    fieldGraded,
    fieldAccuracy: fieldGraded ? (s.field_accuracy ?? null) : null,
    fieldTextDisagree: s.field_text_disagree ?? 0,
    status: status(s, cases),
    best: false,
  }
}

const usable = (r: PhantomRow) => r.status === 'ok' || r.status === 'partial'

/** Rows best first: more right readings, then fewer self-contradictions, fewer mirrored sides, faster. */
export function phantomRows(result: PhantomBenchmarkResult): PhantomRow[] {
  const rows = result.models.map((m) => row(m.model, m.summary, result.cases.length))
  rows.sort(
    (a, b) =>
      Number(usable(b)) - Number(usable(a)) ||
      (b.accuracy ?? -1) - (a.accuracy ?? -1) ||
      a.contradictions - b.contradictions ||
      a.mirrored - b.mirrored ||
      (a.medianS ?? Infinity) - (b.medianS ?? Infinity),
  )
  const [first, second] = rows
  if (first && usable(first) && (first.accuracy ?? 0) > 0) {
    const ahead =
      !second ||
      !usable(second) ||
      (first.accuracy ?? 0) > (second.accuracy ?? 0) ||
      ((first.accuracy ?? 0) === (second.accuracy ?? 0) && first.contradictions < second.contradictions)
    first.best = ahead
  }
  return rows
}

export type CellTone = 'good' | 'bad' | 'mixed' | 'quiet'

const TONES: Record<string, CellTone> = {
  correct: 'good',
  correct_side: 'good',
  none: 'good',
  wrong: 'bad',
  mirrored: 'bad',
  missed: 'bad',
  false_lesion: 'bad',
  mixed: 'mixed',
  no_side: 'mixed',
  silent: 'quiet',
}

export function toneOf(outcome: string): CellTone {
  return TONES[outcome] ?? 'quiet'
}

/** One model's outcomes on one phantom, in the order of the phantom's graded aspects, lesion last. */
export function caseOutcomes(
  aspectKeys: string[],
  hasLesion: boolean,
  view: PhantomCaseView | undefined,
): { key: string; outcome: string; tone: CellTone }[] {
  if (!view) return []
  const cells: { key: string; outcome: string; tone: CellTone }[] = aspectKeys.map((key) => {
    const outcome: string = view.aspects[key]?.outcome ?? 'silent'
    return { key, outcome, tone: toneOf(outcome) }
  })
  if (hasLesion || view.lesion.outcome === 'false_lesion') {
    cells.push({ key: 'lesion', outcome: view.lesion.outcome, tone: toneOf(view.lesion.outcome) })
  }
  return cells
}

/** Whether any model gave readings as fields: only then does the card show the field column. */
export function hasFieldReadings(rows: PhantomRow[]): boolean {
  return rows.some((r) => r.fieldGraded > 0)
}
