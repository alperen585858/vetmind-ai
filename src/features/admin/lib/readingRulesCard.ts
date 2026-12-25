import type {
  ReadingRulesAspect,
  ReadingRulesGroupScore,
  ReadingRulesLanguage,
  ReadingRulesMiss,
  ReadingRulesScorecard,
} from '../../../shared/types'

export const ASPECT_ORDER: ReadingRulesAspect[] = ['symmetry', 'size', 'wider_side', 'midline']

export const percent = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0

export interface AspectRow {
  aspect: ReadingRulesAspect
  right: number
  sentences: number
  percent: number
  reversed: number
  missed: number
  invented: number
}

/** One row per aspect, in a fixed order whatever order the file has. */
export function aspectRows(card: ReadingRulesScorecard): AspectRow[] {
  return ASPECT_ORDER.flatMap((aspect) => {
    const a = card.aspects.find((x) => x.aspect === aspect)
    if (!a) return []
    const t = a.tally
    return [{
      aspect,
      right: t.right,
      sentences: t.sentences,
      percent: percent(t.right, t.sentences),
      reversed: t.reversed,
      missed: t.missed,
      invented: t.invented,
    }]
  })
}

export interface Change {
  /** Percentage points of right readings, newest minus the one before. */
  points: number
  reversedBefore: number
  reversedNow: number
}

/** How the newest scorecard compares with the one before it; null when there is none. */
export function change(card: ReadingRulesScorecard): Change | null {
  const before = card.previous
  if (!before) return null
  const now = card.latest
  return {
    points: Math.round((percent(now.right, now.readings) - percent(before.right, before.readings)) * 10) / 10,
    reversedBefore: before.reversed,
    reversedNow: now.reversed,
  }
}

/** Groups with wrong sentences, most first; ties by name so the order does not jump. */
export function weakGroups(groups: ReadingRulesGroupScore[], limit = 6): ReadingRulesGroupScore[] {
  return groups
    .filter((g) => g.wrong_sentences > 0)
    .sort((a, b) => b.wrong_sentences - a.wrong_sentences || a.group.localeCompare(b.group))
    .slice(0, limit)
}

export interface LanguageRow {
  language: ReadingRulesLanguage
  sentences: number
  right: number
  readings: number
  percent: number
  reversed: number
}

/** Turkish first, then English; none for a scorecard of one language (the aspect rows say it all). */
export function languageRows(card: ReadingRulesScorecard): LanguageRow[] {
  const rows = (['tr', 'en'] as const).flatMap((language) => {
    const l = (card.languages ?? []).find((x) => x.language === language)
    if (!l) return []
    const t = l.tally
    return [{ language, sentences: l.sentences, right: t.right, readings: t.sentences, percent: percent(t.right, t.sentences), reversed: t.reversed }]
  })
  return rows.length > 1 ? rows : []
}

/** A list key that stays unique when both languages have the same line number. */
export const missKey = (m: ReadingRulesMiss): string => `${m.language ?? 'tr'}-${m.line}-${m.aspect}`

/** Reversed readings are the dangerous ones: they say the opposite of the sentence. */
export const reversedMisses = (misses: ReadingRulesMiss[]): ReadingRulesMiss[] =>
  misses.filter((m) => m.outcome === 'reversed')

/** The scorecard writes readings in Turkish ("kayma yok"); the screen translates them by key. */
const READING_KEYS: Record<string, string> = {
  simetrik: 'simetrik',
  asimetrik: 'asimetrik',
  'normal boyutta': 'normal',
  genişlemiş: 'genis',
  'sağ daha geniş': 'sag',
  'sol daha geniş': 'sol',
  'kayma yok': 'yok',
  'kayma var': 'var',
  '-': 'none',
}

export const readingKey = (reading: string): string | null => READING_KEYS[reading] ?? null
