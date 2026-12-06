/**
 * One-click fixes for warnings whose right answer is known: the sentence says one side and the
 * finding it cites the other ("sağ" → "sol"), it names a vertebral level no finding reports
 * while the findings name exactly one, or it gives the patient the other sex than the case record. The fix only edits the editor text; the radiologist still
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
// Sex words only where they describe the patient ("erkek köpek", "kastre erkek"): "dişi" is also
// "its tooth". Mirrors _SEX_PHRASE_RE in backend/app/llm/consistency.py.
const SEX_PHRASE_RE =
  /(?<!\p{L})(dişi|erkek|female|male)(?=\s+(?:köpe|kedi|hasta|hayvan|dog|cat|patient))|(?<=(?:yaşında|aylık|kısırlaştırılmış|kastre|intakt|spayed|neutered|castrated|intact|old|year-old)\s+)(dişi|erkek|female|male)(?!\p{L})/giu
const SEX_TO: Record<'female' | 'male', Record<string, string>> = {
  female: { erkek: 'dişi', male: 'female' },
  male: { dişi: 'erkek', female: 'male' },
}

function replaceSex(sentence: string, record: 'female' | 'male'): string {
  return sentence.replace(SEX_PHRASE_RE, (w) => {
    const to = SEX_TO[record][w.toLocaleLowerCase('tr-TR')]
    if (!to) return w
    return w.charAt(0) === w.charAt(0).toLocaleUpperCase('tr-TR') ? capitalize(to) : to
  })
}

export type WarningFix = { key: SectionKey; next: ReportSections; start: number; end: number }

// Section names the backend checker writes ("Consistency: impression says …") → editor sections.
const WARNING_SECTION: Record<string, SectionKey> = {
  findings: 'bulgular',
  impression: 'degerlendirme',
}

/** The editor section a warning is about, when the warning names one we know. */
export function warningSection(raw: string): SectionKey | null {
  const m = raw.match(/^Consistency: (\w+) /)
  return (m && WARNING_SECTION[m[1]!]) || null
}

function occurrences(text: string, want: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  let offset = 0
  for (let at = locateSentence(text, want); at; at = locateSentence(text.slice(offset), want)) {
    out.push({ start: offset + at.start, end: offset + at.end })
    offset += at.end
    if (offset >= text.length) break
  }
  return out
}

/**
 * Where a warning's quoted sentence sits in the editor text, if it is still there. With `key`
 * only that section is searched (#219: the same sentence may sit in findings and impression).
 * With `unique`, a sentence found more than once gives null: no guessing which one is meant.
 */
export function locateQuote(
  sections: ReportSections,
  quote: string,
  opts?: { key?: SectionKey | null; unique?: boolean },
): { key: SectionKey; start: number; end: number } | null {
  const want = quote.replace(/…$/, '').trim()
  if (!want) return null
  const keys = opts?.key ? [opts.key] : FIX_SECTIONS
  const hits: { key: SectionKey; start: number; end: number }[] = []
  for (const key of keys) {
    const found = opts?.unique ? occurrences(sections[key] ?? '', want) : [locateSentence(sections[key] ?? '', want)].filter(Boolean) as { start: number; end: number }[]
    for (const at of found) hits.push({ key, ...at })
    if (!opts?.unique && hits.length) break
  }
  if (opts?.unique && hits.length !== 1) return null
  return hits[0] ?? null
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
  const sex = raw.match(/^Consistency: \w+ gives another sex \("(.+?)"\) but the case record says (female|male)\./s)
  const quote = side?.[2] ?? level?.[2] ?? sex?.[1]
  if (!quote) return null
  // Fix only the section the warning is about, and only an unambiguous sentence (#219).
  const at = locateQuote(sections, quote, { key: warningSection(raw), unique: true })
  if (!at) return null
  const text = sections[at.key] ?? ''
  const span = sentenceAround(text, at.start, at.end, /…\s*$/.test(quote))
  const sentence = text.slice(span.start, span.end)
  let fixed = sentence
  if (side) fixed = replaceSide(sentence, side[1] as 'left' | 'right')
  else if (level && sentence.includes(level[1])) fixed = sentence.split(level[1]).join(level[3].trim())
  else if (sex) fixed = replaceSex(sentence, sex[2] as 'female' | 'male')
  if (fixed === sentence) return null
  return {
    key: at.key,
    next: { ...sections, [at.key]: text.slice(0, span.start) + fixed + text.slice(span.end) },
    start: span.start,
    end: span.start + fixed.length,
  }
}
