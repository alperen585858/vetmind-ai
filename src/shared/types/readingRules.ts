/** GET /models/reading-rules/latest (backend/app/evaluation/reading_rules.py, ScorecardView). */
export type ReadingRulesAspect = 'symmetry' | 'size' | 'wider_side' | 'midline'
export type ReadingRulesOutcome = 'right' | 'reversed' | 'missed' | 'invented'
export type ReadingRulesLanguage = 'tr' | 'en'

export interface ReadingRulesTally {
  sentences: number
  right: number
  reversed: number
  missed: number
  invented: number
}

export interface ReadingRulesTotals {
  file: string
  created_at: string
  label: string
  readings: number
  right: number
  reversed: number
}

export interface ReadingRulesAspectScore {
  aspect: ReadingRulesAspect
  label_tr: string
  tally: ReadingRulesTally
  accuracy: number
}

export interface ReadingRulesGroupScore {
  group: string
  sentences: number
  wrong_sentences: number
  tally: ReadingRulesTally
}

export interface ReadingRulesMiss {
  line: number
  /** Missing in scorecards from before the English set: Turkish. */
  language?: ReadingRulesLanguage
  group: string
  text: string
  aspect: ReadingRulesAspect
  expected: string
  got: string
  outcome: Exclude<ReadingRulesOutcome, 'right'>
}

export interface ReadingRulesScorecard {
  latest: ReadingRulesTotals
  previous: ReadingRulesTotals | null
  sentences: number
  sentences_all_right: number
  aspects: ReadingRulesAspectScore[]
  groups: ReadingRulesGroupScore[]
  /** Empty for a scorecard from before the English set. */
  languages: ReadingRulesLanguageScore[]
  misses: ReadingRulesMiss[]
  misses_total: number
}

export interface ReadingRulesLanguageScore {
  language: ReadingRulesLanguage
  sentences: number
  sentences_all_right: number
  tally: ReadingRulesTally
}
