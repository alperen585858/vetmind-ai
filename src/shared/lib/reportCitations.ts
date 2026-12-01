/**
 * Report text helpers for the radiologist reading room: clickable [F1] markers and the
 * sentence check (the model's own claim check, shown in plain words).
 */
import type { BackendFindings, BackendSentenceVerdict, VerdictLabel } from '../types'

export type TextPart =
  | { kind: 'text'; text: string }
  | { kind: 'cite'; raw: string; aliases: string[] }

/** "[F1]", "[F1, S2]", "[F1,F2]" — the marker groups the drafts use. */
const MARKER_GROUP = /\[((?:[FS]\d+)(?:\s*,\s*[FS]\d+)*)\]/g

/** Splits report text into plain text and marker groups, in order. */
export function splitCitations(text: string): TextPart[] {
  const parts: TextPart[] = []
  let last = 0
  for (const m of text.matchAll(MARKER_GROUP)) {
    const start = m.index ?? 0
    if (start > last) parts.push({ kind: 'text', text: text.slice(last, start) })
    parts.push({ kind: 'cite', raw: m[0], aliases: m[1]!.split(',').map((a) => a.trim()) })
    last = start + m[0].length
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) })
  return parts
}

/** Image finding for a marker like "F2": via the draft's citation map, else by list order. */
export function findingForAlias(
  alias: string,
  findings: BackendFindings | null | undefined,
  citationMap?: Record<string, string> | null,
) {
  const items = findings?.findings ?? []
  if (!/^F\d+$/.test(alias)) return null
  const id = citationMap?.[alias]
  if (id) {
    const hit = items.find((f) => f.finding_id === id)
    if (hit) return hit
  }
  return items[Number(alias.slice(1)) - 1] ?? null
}

export type CheckTone = 'ok' | 'check' | 'conflict'

/** The four checker labels in three plain tones the radiologist acts on. */
export function toneOf(label: VerdictLabel): CheckTone {
  if (label === 'supported') return 'ok'
  if (label === 'contradicted') return 'conflict'
  return 'check'
}

export type SentenceMark = {
  start: number
  end: number
  tone: CheckTone
  label: VerdictLabel
  note?: string
}

function normalize(s: string): { text: string; map: number[] } {
  // Collapse whitespace; keep a map from normalized index back to the original index.
  let text = ''
  const map: number[] = []
  let space = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (/\s/.test(ch)) {
      if (!space && text) {
        text += ' '
        map.push(i)
      }
      space = true
    } else {
      text += ch
      map.push(i)
      space = false
    }
  }
  return { text: text.trimEnd(), map }
}

/** Where a checked sentence sits in the (possibly edited) section text; null when it was rewritten. */
export function locateSentence(text: string, sentence: string): { start: number; end: number } | null {
  const want = normalize(sentence).text
  if (!want) return null
  const hay = normalize(text)
  let at = hay.text.indexOf(want)
  let len = want.length
  if (at < 0) {
    // The checker may have glued a trailing marker on ("… var. [F1]"): match the words only.
    const words = normalize(sentence.replace(MARKER_GROUP, ' ')).text.replace(/[\s.;,]+$/, '')
    if (words.length < 12) return null
    at = hay.text.indexOf(words)
    len = words.length
    if (at < 0) return null
  }
  const start = hay.map[at]!
  const end = hay.map[at + len - 1]! + 1
  return { start, end }
}

/** Marks for one section, skipping sentences the radiologist has since rewritten. */
export function sentenceMarks(text: string, verdicts: BackendSentenceVerdict[]): SentenceMark[] {
  const out: SentenceMark[] = []
  for (const v of verdicts) {
    const at = locateSentence(text, v.sentence)
    if (!at) continue
    if (out.some((o) => at.start < o.end && o.start < at.end)) continue
    out.push({ ...at, tone: toneOf(v.label), label: v.label, note: v.note || undefined })
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Backend section name → editor section key. */
export const VERDICT_SECTION: Record<string, 'bulgular' | 'degerlendirme'> = {
  findings: 'bulgular',
  impression: 'degerlendirme',
}

export type CheckSummary = { total: number; ok: number; check: number; conflict: number }

/** Counts over the sentences that are still in the report as the checker saw them. */
export function checkSummary(
  sections: Partial<Record<string, string>>,
  verdicts: BackendSentenceVerdict[] | null | undefined,
): CheckSummary {
  const sum: CheckSummary = { total: 0, ok: 0, check: 0, conflict: 0 }
  for (const v of verdicts ?? []) {
    const key = VERDICT_SECTION[v.section]
    if (!key || !locateSentence(sections[key] ?? '', v.sentence)) continue
    sum.total += 1
    sum[toneOf(v.label)] += 1
  }
  return sum
}
