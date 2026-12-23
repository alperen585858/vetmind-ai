import { translate, type TranslateFn } from '../../i18n'

/**
 * Turns backend validation_warnings (English, machine-shaped) into categorized items in the
 * reader's language for the reviewer. Grounding warnings come from backend/app/llm/grounding.py.
 */

export type WarningKind = 'overclaim' | 'unknown_ref' | 'uncited' | 'omitted' | 'system'

export interface ReviewWarning {
  kind: WarningKind
  title: string
  section?: string
  detail: string
  raw: string
}

export const KIND_ORDER: WarningKind[] = ['overclaim', 'unknown_ref', 'uncited', 'omitted', 'system']

const turkish: TranslateFn = (key, params) => translate('tr', key, params)

export function parseWarning(raw: string, t: TranslateFn = turkish): ReviewWarning {
  const text = (key: string, params?: Record<string, string>) => t(`draftWarnings.${key}`, params)
  // A name the catalog does not know (a newer server) is shown as the server wrote it.
  const word = (group: string, name: string) => {
    const path = `draftWarnings.${group}.${name}`
    const found = t(path)
    return found === path ? name : found
  }
  let m = raw.match(/^Grounding: (\d+) uncited statement\(s\) in (\w+): (.*?)\.?$/s)
  if (m) {
    return { kind: 'uncited', title: text('uncitedTitle', { count: m[1] }), section: word('section', m[2]), detail: m[3], raw }
  }
  m = raw.match(/^Grounding: (\w+) cites unknown reference\(s\) ([^—]+?) —/)
  if (m) {
    return {
      kind: 'unknown_ref',
      title: text('unknownRefTitle'),
      section: word('section', m[1]),
      detail: text('unknownRef', { refs: m[2].trim() }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) contains a (.+?) statement \("(.+?)"\)/)
  if (m) {
    return {
      kind: 'overclaim',
      title: word('overclaimTitle', m[2]),
      section: word('section', m[1]),
      detail: text('overclaim', { quote: m[3] }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) cites or copies prompt guidance \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'unknown_ref',
      title: text('guidanceTitle'),
      section: word('section', m[1]),
      detail: text('guidance', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) calls a structure normal \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('baselessNormalTitle'),
      section: word('section', m[1]),
      detail: text('baselessNormal', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) states an uncertain finding as certain \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('raisedCertaintyTitle'),
      section: word('section', m[1]),
      detail: text('raisedCertainty', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) reports a disc herniation or cord compression \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('compressionTitle'),
      section: word('section', m[1]),
      detail: text('compression', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Image check: finding (\S+) says (left|right) but its marked region is on the patient's (left|right) side/)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('imageSideTitle'),
      detail: text('imageSide', { finding: m[1], said: word('side', m[2]), shown: word('side', m[3]) }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) says (left|right) \("(.+?)"\) but the cited finding is on the (\w+) side/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('sideTitle'),
      section: word('section', m[1]),
      detail: text('sideMixup', { said: word('side', m[2]), known: word('side', m[4]), quote: m[3] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) names level (\S+) \("(.+?)"\) that no finding reports \(findings: (.+?)\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('levelTitle'),
      section: word('section', m[1]),
      detail: text('level', { level: m[2], known: m[4], quote: m[3] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) gives a size of (.+?) \("(.+?)"\) that no finding measures \(findings: (.+?)\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('sizeTitle'),
      section: word('section', m[1]),
      detail: text('size', { size: m[2], known: m[4], quote: m[3] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) names another species \("(.+?)"\) but the patient is a (\w+)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('speciesTitle'),
      section: word('section', m[1]),
      detail: text(m[3] === 'cat' ? 'speciesCat' : 'speciesDog', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) gives another sex \("(.+?)"\) but the case record says (\w+)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('sexTitle'),
      section: word('section', m[1]),
      detail: text(m[3] === 'female' ? 'sexFemale' : 'sexMale', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) has an English sentence \("(.+?)"\) in a Turkish draft/s)
  if (m) {
    return {
      kind: 'uncited',
      title: text('englishTitle'),
      section: word('section', m[1]),
      detail: text('english', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) predicts a clinical exam result or prognosis \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('predictionTitle'),
      section: word('section', m[1]),
      detail: text('prediction', { quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Consistency: the draft calls the (.+?) both asymmetric \("(.+?)"\) and symmetric \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: text('contradictionTitle'),
      detail: text('contradiction', { structure: word('structure', m[1]), asymmetric: m[2], symmetric: m[3] }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) states one of two opposite readings alone: "(.+?)" — other slices read it the other way \((.+?)\)/s)
  if (m) {
    return {
      kind: 'uncited',
      title: text('oneSidedTitle'),
      section: word('section', m[1]),
      detail: text('oneSided', { others: m[3], quote: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) gave one of two opposite readings; .*?: "(.*)"$/s)
  if (m) {
    return {
      kind: 'omitted',
      title: text('replacedReadingTitle'),
      section: word('section', m[1]),
      // No quote marks: the sentence is no longer in the text, so there is nothing to jump to.
      detail: text('replacedReading', { replaced: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\d+) differential\(s\) without citation: (.*?)\.?$/s)
  if (m) {
    return { kind: 'uncited', title: text('differentialTitle', { count: m[1] }), section: word('section', 'differentials'), detail: m[2], raw }
  }
  m = raw.match(/^Grounding: model left section\(s\) empty: (.+?) —/)
  if (m) {
    const names = m[1].split(/,\s*/).map((k) => word('section', k)).join(', ')
    return { kind: 'omitted', title: text('emptyTitle'), detail: text('empty', { sections: names }), raw }
  }
  m = raw.match(/^Verification: (\w+) sentence is (\w+) \((\w+)\): "(.*?)"(?: — (.*))?$/s)
  if (m) {
    const [, section, label, error, sentence, note] = m
    return {
      kind: label === 'partially_supported' ? 'uncited' : 'overclaim',
      title: `${word('verdict', label)}${error !== 'unsupported_claim' ? ` · ${word('verdictError', error)}` : ''}`,
      section: word('section', section),
      detail: note ? `“${sentence}” — ${note}` : `“${sentence}”`,
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) had a safety alert no DICOM header check raised; .*?: "(.*)"$/s)
  if (m) {
    return {
      kind: 'omitted',
      title: text('removedAlertTitle'),
      section: word('section', m[1]),
      // No quote marks: the sentence is no longer in the text, so there is nothing to jump to.
      detail: text('removedAlert', { removed: m[2] }),
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) has a safety alert line/)
  if (m) {
    return {
      kind: 'omitted',
      title: text('unfoundedAlertTitle'),
      section: word('section', m[1]),
      detail: text('unfoundedAlert'),
      raw,
    }
  }
  m = raw.match(/^Grounding: imaging finding\(s\) not mentioned in the draft: (.*?)\.?$/)
  if (m) {
    return { kind: 'omitted', title: text('omittedTitle'), detail: m[1], raw }
  }
  return { kind: 'system', title: text('systemTitle'), detail: raw, raw }
}

export function parseWarnings(raw: readonly string[] | null | undefined, t?: TranslateFn): ReviewWarning[] {
  const items = (raw ?? []).map((w) => parseWarning(w, t))
  return items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
}

export type TextPart = { type: 'text'; value: string } | { type: 'cite'; aliases: string[] }

const MARKER_RE = /\[\s*([FS]\d+(?:\s*[,;]\s*[FS]\d+)*)\s*\]/g

/** Split report text into plain text and citation groups ([F1], [F1, S2]). */
export function splitCitations(text: string): TextPart[] {
  const parts: TextPart[] = []
  let last = 0
  for (const m of text.matchAll(MARKER_RE)) {
    const at = m.index ?? 0
    if (at > last) parts.push({ type: 'text', value: text.slice(last, at) })
    parts.push({ type: 'cite', aliases: m[1].split(/\s*[,;]\s*/) })
    last = at + m[0].length
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) })
  return parts
}

/** Check id of a raw warning, as the backend names it (app/llm/warning_feedback.py `_KINDS`;
 *  keep the two lists in step — tests/test_warning_kind_parity.py compares them). */
const CHECK_PATTERNS: [string, RegExp][] = [
  ['side', /^Consistency: \w+ says (?:left|right) /],
  ['level', /^Consistency: \w+ names level /],
  ['size', /^Consistency: \w+ gives a size of /],
  ['species', /^Consistency: \w+ names another species /],
  ['sex', /^Consistency: \w+ gives another sex /],
  ['english', /^Consistency: \w+ has an English sentence /],
  ['compression', /^Consistency: \w+ reports a disc herniation/],
  ['unsupported_normal', /^Consistency: \w+ calls a structure normal /],
  ['certainty', /^Consistency: \w+ states an uncertain finding as certain /],
  ['clinical_prediction', /^Consistency: \w+ predicts a clinical exam result/],
  ['contradiction', /^Consistency: the draft calls the /],
  ['overclaim', /^Grounding: \w+ contains a .+ statement/],
  ['one_sided_reading', /^Grounding: \w+ (?:states|gave) one of two opposite readings/],
  ['uncited', /^Grounding: \d+ (?:uncited statement|differential\(s\) without citation)/],
  ['unknown_reference', /^Grounding: \w+ cites unknown reference/],
  ['invented_safety', /^Grounding: \w+ (?:has a safety alert line|had a safety alert)/],
  ['omitted_finding', /^Grounding: imaging finding\(s\) not mentioned/],
  ['empty_section', /^Grounding: model left section/],
  ['image_side', /^Image check: finding \S+ says (?:left|right) /],
  ['verifier', /^Verification: /],
]

export function warningCheck(raw: string): string | null {
  for (const [id, re] of CHECK_PATTERNS) if (re.test(raw)) return id
  return null
}

/** Checks whose warnings are serious by default (shown first); an admin can demote these. */
export const SERIOUS_CHECKS = new Set([
  'side', 'level', 'size', 'species', 'sex', 'image_side', 'compression', 'clinical_prediction',
  'contradiction', 'overclaim', 'unknown_reference',
])
