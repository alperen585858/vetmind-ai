/**
 * One-click fixes for warnings whose right answer is known: the sentence says one side and the
 * finding it cites the other ("sağ" → "sol"), or it names a vertebral level no finding reports
 * while the findings name exactly one. The fix only edits the editor text; the radiologist still
 * reads it and saves.
 */
import { locateSentence } from './reportCitations'
import type { ReportSections, SectionKey } from '../types'

export const FIX_SECTIONS: SectionKey[] = ['klinikOzet', 'bulgular', 'degerlendirme', 'ayiriciTanilar', 'oneriler']

// Turkish side words and their counterpart, same suffix ("sağında" ↔ "solunda").
const SIDE_PAIRS: [string, string][] = [
  ['sağ', 'sol'],
  ['sağda', 'solda'],
  ['sağdan', 'soldan'],
  ['sağdaki', 'soldaki'],
  ['sağa', 'sola'],
  ['sağın', 'solun'],
  ['sağında', 'solunda'],
  ['sağındaki', 'solundaki'],
  ['sağdadır', 'soldadır'],
  ['right', 'left'],
]

function capitalize(w: string): string {
  return w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1)
}

/** word → replacement for one direction ("right" said, "left" meant: sağ → sol). */
function sideMap(said: 'left' | 'right'): Map<string, string> {
  const map = new Map<string, string>()
  for (const [right, left] of SIDE_PAIRS) {
    const [from, to] = said === 'right' ? [right, left] : [left, right]
    map.set(from, to)
    map.set(capitalize(from), capitalize(to))
  }
  return map
}

const WORD_RE = /[\p{L}]+/gu

function replaceSide(sentence: string, said: 'left' | 'right'): string {
  const map = sideMap(said)
  return sentence.replace(WORD_RE, (w) => map.get(w) ?? w)
}

/** The fixed sections, and where the fixed sentence now sits. */
export type WarningFix = { key: SectionKey; next: ReportSections; start: number; end: number }

/** Where a warning's quoted sentence sits in the editor text, if it is still there. */
export function locateQuote(sections: ReportSections, quote: string): { key: SectionKey; start: number; end: number } | null {
  const want = quote.replace(/…$/, '').trim()
  if (!want) return null
  for (const key of FIX_SECTIONS) {
    const at = locateSentence(sections[key] ?? '', want)
    if (at) return { key, ...at }
  }
  return null
}

function sentenceAround(text: string, start: number, end: number, cut: boolean): { start: number; end: number } {
  // A quote cut short ("…") stops mid-sentence: extend to the end of its sentence.
  if (!cut) return { start, end }
  const tail = text.slice(end).search(/[.!?\n]/)
  return { start, end: tail < 0 ? text.length : end + tail }
}

/** The fixed sections for a warning, or null when it has no safe automatic fix. */
export function proposeFix(raw: string, sections: ReportSections | undefined): WarningFix | null {
  if (!sections) return null
  const side = raw.match(/^Consistency: \w+ says (left|right) \("(.+?)"\) but the cited finding is on the (left|right) side/s)
  const level = raw.match(/^Consistency: \w+ names level (\S+) \("(.+?)"\) that no finding reports \(findings: ([^,)]+)\)/s)
  const quote = side?.[2] ?? level?.[2]
  if (!quote) return null
  const at = locateQuote(sections, quote)
  if (!at) return null
  const text = sections[at.key] ?? ''
  const span = sentenceAround(text, at.start, at.end, /…\s*$/.test(quote))
  const sentence = text.slice(span.start, span.end)
  let fixed = sentence
  if (side) fixed = replaceSide(sentence, side[1] as 'left' | 'right')
  else if (level && sentence.includes(level[1])) fixed = sentence.split(level[1]).join(level[3].trim())
  if (fixed === sentence) return null
  return {
    key: at.key,
    next: { ...sections, [at.key]: text.slice(0, span.start) + fixed + text.slice(span.end) },
    start: span.start,
    end: span.start + fixed.length,
  }
}
