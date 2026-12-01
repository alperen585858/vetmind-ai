import { SPINE_LEVELS } from './cordLesion'
import type { ReportFigureSpec } from '../types/report'

/** One cell of the spine map: a vertebral body ("T12") or the disc between two ("T12–T13"). */
export type SpineState = 'lesion' | 'normal' | 'mentioned' | 'none'

export type SpineSegment = {
  id: string
  kind: 'body' | 'disc'
  state: SpineState
  /** Level-map slices marking this level (the viewer can jump to them). */
  slices: { sop: string; frameIndex?: number | null }[]
  /** Report sentences that name this level. */
  sentences: string[]
}

/** A lesion running over several levels ("T12–L5 arasında sinyal artışı"). */
export type SpineSpan = { from: string; to: string; sentence: string }

export type SpineMap = { segments: SpineSegment[]; spans: SpineSpan[] }

const DASH = '[–—-]'
// "T12–L5", "T12-T13", "L1–2", "L2" — vertebra letter + number, optional second level.
const LEVEL_RE = new RegExp(`\\b([CTLS])(\\d{1,2})(?:\\s*${DASH}\\s*([CTLS])?(\\d{1,2}))?(?![\\dA-Za-zçğıöşüÇĞİÖŞÜ])`, 'g')
// T1 / T2 are also MR weightings ("T2A", "T2 ağırlıklı", "T1 kontrast"): only a vertebra when the
// text says so or when it is part of a range with another level.
const SEQUENCE_AFTER = /^\s*(?:ağırlık|agirlik|weight|sinyal|hiper|hipo|kontrast|sekans|görüntü|flair|stir|sagittal|transvers|dorsal|tse|fse|\*|\/)/i
const NEGATIVE =
  /\b(?:izlenme|saptanma|görülme|gözlenme|tespit edilme|olağan|korunmuş|normal|bulgu(?:su)? (?:yok|izlenmedi)|no evidence|unremarkable|within normal)/i

const REGION_RANGE: Record<string, [string, string]> = {
  CERVICAL: ['C1', 'T2'],
  THORACOLUMBAR: ['T1', 'S1'],
}

function idx(level: string): number {
  return SPINE_LEVELS.indexOf(level)
}

export function discId(a: string, b: string): string {
  return `${a}–${b}`
}

/** Sentences of the report sections (a line break or ". " ends a sentence; bullets stay whole). */
export function reportSentences(texts: string[]): string[] {
  const out: string[] = []
  for (const text of texts) {
    for (const line of (text || '').split(/\n+/)) {
      for (const part of line.split(/(?<=[.!?])\s+(?=[A-ZÇĞİÖŞÜ0-9•-])/)) {
        const s = part.replace(/^\s*[-•*]\s*/, '').replace(/\s*\[[FS]\d+(?:\s*[,;]\s*[FS]\d+)*\]/g, '').trim()
        if (s) out.push(s)
      }
    }
  }
  return out
}

type Mention = { from: string; to: string | null }

/** Spine levels named in one sentence; MR weightings (T1A, T2 ağırlıklı) are left out. */
export function levelMentions(sentence: string): Mention[] {
  const out: Mention[] = []
  for (const m of sentence.matchAll(LEVEL_RE)) {
    const from = `${m[1]}${Number(m[2])}`
    const to = m[4] ? `${m[3] ?? m[1]}${Number(m[4])}` : null
    if (idx(from) < 0 || (to && idx(to) < 0)) continue
    const after = sentence.slice((m.index ?? 0) + m[0].length)
    if (!to && (from === 'T1' || from === 'T2') && (SEQUENCE_AFTER.test(after) || !/^\s*(?:omur|vertebra|gövde|düzey|disk|spinöz|seviye)/i.test(after))) {
      continue
    }
    if (to && SEQUENCE_AFTER.test(after) && /^T[12]$/.test(from) && /^T[12]$/.test(to)) continue // "T1–T2 ağırlıklı"
    out.push({ from, to })
  }
  return out
}

function markLevel(label: string): { id: string; kind: 'body' | 'disc' } | null {
  const m = label.match(new RegExp(`^\\s*([CTLS])(\\d{1,2})(?:\\s*${DASH}\\s*([CTLS])?(\\d{1,2}))?`))
  if (!m) return null
  const a = `${m[1]}${Number(m[2])}`
  if (idx(a) < 0) return null
  if (!m[4]) return { id: a, kind: 'body' }
  const b = `${m[3] ?? m[1]}${Number(m[4])}`
  return idx(b) === idx(a) + 1 ? { id: discId(a, b), kind: 'disc' } : { id: a, kind: 'body' }
}

/** Levels to draw for the region, widened to every level the report or the level map names. */
function levelRange(region: string | undefined, named: string[]): string[] {
  const [lo, hi] = REGION_RANGE[region ?? ''] ?? REGION_RANGE.THORACOLUMBAR
  let a = idx(lo)
  let b = idx(hi)
  for (const n of named) {
    const i = idx(n)
    if (i >= 0) {
      a = Math.min(a, i)
      b = Math.max(b, i)
    }
  }
  return SPINE_LEVELS.slice(a, b + 1)
}

const RANK: Record<SpineState, number> = { none: 0, mentioned: 1, normal: 2, lesion: 3 }

/** Spine map from the radiologist's level map (marks) and the report text (findings + impression). */
export function buildSpineMap({
  figureSpecs,
  texts,
  region,
}: {
  figureSpecs: ReportFigureSpec[]
  texts: string[]
  region?: string
}): SpineMap {
  const sentences = reportSentences(texts)
  const mentions = sentences.map((s) => ({ s, negative: NEGATIVE.test(s), levels: levelMentions(s) }))
  const named = [
    ...mentions.flatMap((m) => m.levels.flatMap((l) => [l.from, l.to ?? l.from])),
    ...figureSpecs.flatMap((sp) => sp.items.flatMap((it) => (it.marks ?? []).map((mk) => markLevel(mk.label)?.id.split('–')[0] ?? ''))),
  ].filter(Boolean)
  const levels = levelRange(region, named)

  const segments: SpineSegment[] = []
  const byId = new Map<string, SpineSegment>()
  levels.forEach((lv, i) => {
    const body: SpineSegment = { id: lv, kind: 'body', state: 'none', slices: [], sentences: [] }
    segments.push(body)
    byId.set(lv, body)
    const next = levels[i + 1]
    if (next) {
      const disc: SpineSegment = { id: discId(lv, next), kind: 'disc', state: 'none', slices: [], sentences: [] }
      segments.push(disc)
      byId.set(disc.id, disc)
    }
  })
  const raise = (seg: SpineSegment | undefined, state: SpineState) => {
    if (seg && RANK[state] > RANK[seg.state]) seg.state = state
  }

  for (const spec of figureSpecs) {
    if (spec.kind !== 'level_map') continue
    for (const it of spec.items) {
      for (const mk of it.marks ?? []) {
        const lv = markLevel(mk.label)
        const seg = lv ? byId.get(lv.id) : undefined
        if (!seg) continue
        raise(seg, mk.lesion ? 'lesion' : 'normal')
        if (!seg.slices.some((x) => x.sop === it.sop_instance_uid)) {
          seg.slices.push({ sop: it.sop_instance_uid, frameIndex: it.frame_index })
        }
      }
    }
  }

  const spans: SpineSpan[] = []
  for (const { s, negative, levels: found } of mentions) {
    for (const { from, to } of found) {
      const a = idx(from)
      const b = to ? idx(to) : a
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      const adjacentDisc = to !== null && hi === lo + 1
      const ids = adjacentDisc
        ? [discId(SPINE_LEVELS[lo], SPINE_LEVELS[hi])]
        : SPINE_LEVELS.slice(lo, hi + 1)
      for (const id of ids) {
        const seg = byId.get(id)
        if (!seg) continue
        if (!seg.sentences.includes(s)) seg.sentences.push(s)
        raise(seg, negative ? 'normal' : 'mentioned')
      }
      if (!negative && to !== null && hi > lo + 1) {
        spans.push({ from: SPINE_LEVELS[lo], to: SPINE_LEVELS[hi], sentence: s })
      }
    }
  }
  return { segments, spans }
}
