/**
 * Turns backend validation_warnings (English, machine-shaped) into Turkish, categorized
 * items for the reviewer. Grounding warnings come from backend/app/llm/grounding.py.
 */

export type WarningKind = 'overclaim' | 'unknown_ref' | 'uncited' | 'omitted' | 'system'

export interface ReviewWarning {
  kind: WarningKind
  title: string
  section?: string
  detail: string
  raw: string
}

const SECTION_TR: Record<string, string> = {
  technique: 'Teknik',
  findings: 'Bulgular',
  impression: 'Değerlendirme',
  recommendations: 'Öneriler',
  differentials: 'Ayırıcı tanılar',
}

const SIDE_TR: Record<string, string> = { left: 'sol', right: 'sağ' }

const OVERCLAIM_TR: Record<string, string> = {
  'definitive diagnosis': 'Kesin tanı ifadesi',
  certainty: 'Kesinlik ifadesi',
  'confirmed diagnosis': 'Doğrulanmış tanı ifadesi',
  'excluded diagnosis': 'Tanı dışlama ifadesi',
  'absence of disease': 'Hastalık yokluğu ifadesi',
}

const STRUCTURE_TR: Record<string, string> = {
  ventricles: 'ventriküller',
  hemispheres: 'hemisferler',
  cerebellum: 'serebellum',
  thalamus: 'talamus',
  'caudate nuclei': 'kaudat çekirdekler',
  hippocampus: 'hipokampus',
  'olfactory bulbs': 'olfaktör bulbuslar',
  brainstem: 'beyin sapı',
  'tympanic bullae': 'timpanik bullalar',
  'frontal sinuses': 'sinüsler',
  'temporal muscles': 'temporal kaslar',
  'spinal cord': 'omurilik',
}

const VERDICT_TR: Record<string, string> = {
  contradicted: 'Kanıtla çelişen ifade',
  unsupported: 'Kanıtla desteklenmeyen ifade',
  partially_supported: 'Kısmen desteklenen ifade',
}

const VERDICT_ERROR_TR: Record<string, string> = {
  invented_finding: 'uydurma bulgu',
  overstated_certainty: 'abartılmış kesinlik',
  wrong_location: 'yanlış konum',
  irrelevant_source: 'alakasız kaynak',
}

export const KIND_ORDER: WarningKind[] = ['overclaim', 'unknown_ref', 'uncited', 'omitted', 'system']

export function parseWarning(raw: string): ReviewWarning {
  let m = raw.match(/^Grounding: (\d+) uncited statement\(s\) in (\w+): (.*?)\.?$/s)
  if (m) {
    return { kind: 'uncited', title: `${m[1]} kaynaksız ifade`, section: SECTION_TR[m[2]] ?? m[2], detail: m[3], raw }
  }
  m = raw.match(/^Grounding: (\w+) cites unknown reference\(s\) ([^—]+?) —/)
  if (m) {
    return {
      kind: 'unknown_ref',
      title: 'Geçersiz atıf',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `${m[2].trim()} modele verilen bulgu/kaynak listesinde yok.`,
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) contains a (.+?) statement \("(.+?)"\)/)
  if (m) {
    return {
      kind: 'overclaim',
      title: OVERCLAIM_TR[m[2]] ?? m[2],
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[3]}” — taslak bulguları temkinli dille ifade etmeli.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) reports a disc herniation or cord compression \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Bulgularda olmayan disk basısı',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[2]}” — görüntü modelinin bulgularında disk hernisi ya da bası yok; görüntülerde kontrol edin.`,
      raw,
    }
  }
  m = raw.match(/^Image check: finding (\S+) says (left|right) but its marked region is on the patient's (left|right) side/)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Görüntüde taraf uyuşmuyor',
      detail: `${m[1]} bulgusu ${SIDE_TR[m[2]]} tarafta deniyor, ama işaretlediği bölge görüntüde hastanın ${SIDE_TR[m[3]]} tarafında. Görüntülerde kontrol edin.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) says (left|right) \("(.+?)"\) but the cited finding is on the (\w+) side/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Taraf karışıklığı',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[3]}” — cümlede ${SIDE_TR[m[2]]} yazıyor, dayandığı bulgu ${SIDE_TR[m[4]] ?? m[4]} tarafta. Görüntülerde kontrol edin.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) names level (\S+) \("(.+?)"\) that no finding reports \(findings: (.+?)\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Bulgularda olmayan seviye',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[3]}” — ${m[2]} seviyesi bulgularda yok (bulgular: ${m[4]}). Görüntülerde kontrol edin.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) gives a size of (.+?) \("(.+?)"\) that no finding measures \(findings: (.+?)\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Bulgularda olmayan ölçü',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[3]}” — ${m[2]} ölçüsü bulgularda yok (bulgular: ${m[4]}). Görüntülerde kontrol edin.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) names another species \("(.+?)"\) but the patient is a (\w+)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Yanlış tür',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[2]}” — hasta bir ${m[3] === 'cat' ? 'kedi' : 'köpek'}; cümlede başka bir tür geçiyor.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) gives another sex \("(.+?)"\) but the case record says (\w+)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Yanlış cinsiyet',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[2]}” — vaka kaydında hasta ${m[3] === 'female' ? 'dişi' : 'erkek'}.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) has an English sentence \("(.+?)"\) in a Turkish draft/s)
  if (m) {
    return {
      kind: 'uncited',
      title: 'İngilizce kalmış cümle',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[2]}” — rapor Türkçe; bu cümleyi Türkçe yazın.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: (\w+) predicts a clinical exam result or prognosis \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Görüntüden çıkarılamayacak klinik iddia',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: `“${m[2]}” — muayene sonucu ya da prognoz görüntüden bilinemez; öyküde yoksa çıkarın.`,
      raw,
    }
  }
  m = raw.match(/^Consistency: the draft calls the (.+?) both asymmetric \("(.+?)"\) and symmetric \("(.+?)"\)/s)
  if (m) {
    return {
      kind: 'overclaim',
      title: 'Taslak kendisiyle çelişiyor',
      detail: `${STRUCTURE_TR[m[1]] ?? m[1]} bir yerde asimetrik (“${m[2]}”), başka bir yerde simetrik (“${m[3]}”) deniyor.`,
      raw,
    }
  }
  m = raw.match(/^Grounding: (\d+) differential\(s\) without citation: (.*?)\.?$/s)
  if (m) {
    return { kind: 'uncited', title: `${m[1]} dayanaksız ayırıcı tanı`, section: SECTION_TR.differentials, detail: m[2], raw }
  }
  m = raw.match(/^Grounding: model left section\(s\) empty: (.+?) —/)
  if (m) {
    const names = m[1].split(/,\s*/).map((k) => SECTION_TR[k] ?? k).join(', ')
    return { kind: 'omitted', title: 'Model bölümü boş bıraktı', detail: `${names} — yer tutucu metin ya da otomatik bulgu listesi eklendi; bu bölümleri elle yazın.`, raw }
  }
  m = raw.match(/^Verification: (\w+) sentence is (\w+) \((\w+)\): "(.*?)"(?: — (.*))?$/s)
  if (m) {
    const [, section, label, error, sentence, note] = m
    return {
      kind: label === 'partially_supported' ? 'uncited' : 'overclaim',
      title: `${VERDICT_TR[label] ?? label}${error !== 'unsupported_claim' ? ` · ${VERDICT_ERROR_TR[error] ?? error}` : ''}`,
      section: SECTION_TR[section] ?? section,
      detail: note ? `“${sentence}” — ${note}` : `“${sentence}”`,
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) had a safety alert no DICOM header check raised; .*?: "(.*)"$/s)
  if (m) {
    return {
      kind: 'omitted',
      title: 'Uydurma güvenlik uyarısı çıkarıldı',
      section: SECTION_TR[m[1]] ?? m[1],
      // No quote marks: the sentence is no longer in the text, so there is nothing to jump to.
      detail: `DICOM kontrollerinin hiçbiri bu uyarıyı vermedi. AI yazmıştı, taslaktan çıkarıldı; doğruysa siz ekleyin. Çıkarılan metin: ${m[2]}`,
      raw,
    }
  }
  m = raw.match(/^Grounding: (\w+) has a safety alert line/)
  if (m) {
    return {
      kind: 'omitted',
      title: 'Dayanağı olmayan güvenlik uyarısı',
      section: SECTION_TR[m[1]] ?? m[1],
      detail: 'DICOM kontrollerinin hiçbiri bu uyarıyı vermedi. Doğruluğunu kontrol edin ya da satırı silin.',
      raw,
    }
  }
  m = raw.match(/^Grounding: imaging finding\(s\) not mentioned in the draft: (.*?)\.?$/)
  if (m) {
    return { kind: 'omitted', title: 'Raporda atlanan bulgu', detail: m[1], raw }
  }
  return { kind: 'system', title: 'Sistem notu', detail: raw, raw }
}

export function parseWarnings(raw: readonly string[] | null | undefined): ReviewWarning[] {
  const items = (raw ?? []).map(parseWarning)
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
  ['clinical_prediction', /^Consistency: \w+ predicts a clinical exam result/],
  ['contradiction', /^Consistency: the draft calls the /],
  ['overclaim', /^Grounding: \w+ contains a .+ statement/],
  ['one_sided_reading', /^Grounding: \w+ states one of two opposite readings/],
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
