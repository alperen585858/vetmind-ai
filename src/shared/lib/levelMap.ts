/**
 * Level map for a sagittal spinal MR: the radiologist clicks disc spaces one after another,
 * starting at a disc they can identify (usually L7–S1) and moving cranially (or caudally).
 * Names are counted from that start, so the radiologist — not the software — fixes the levels.
 * Vertebral bodies between two clicked discs can be marked too ("L1 gövdesi").
 */

import type { FigureMark } from '../types/report'

export type Pt = { x: number; y: number }
export type LevelDirection = 'cranial' | 'caudal'

export const VERTEBRAE: readonly string[] = [
  ...Array.from({ length: 7 }, (_, i) => `C${i + 1}`),
  ...Array.from({ length: 13 }, (_, i) => `T${i + 1}`),
  ...Array.from({ length: 7 }, (_, i) => `L${i + 1}`),
  'S1',
]

/** Disc spaces C1–C2 … L7–S1. */
export const DISCS: readonly string[] = VERTEBRAE.slice(0, -1).map((v, i) => `${v}–${VERTEBRAE[i + 1]}`)

export type LevelItem = {
  label: string
  kind: 'disc' | 'body'
  x: number
  y: number
}

/** Disc names for ``count`` clicks, or null past C1–C2 / L7–S1. */
export function discNames(count: number, start: string, direction: LevelDirection): (string | null)[] {
  const i0 = DISCS.indexOf(start)
  return Array.from({ length: count }, (_, k) => {
    if (i0 < 0) return null
    const i = direction === 'cranial' ? i0 - k : i0 + k
    return i >= 0 && i < DISCS.length ? DISCS[i]! : null
  })
}

/** Clicked discs plus the vertebral body between each consecutive pair (at the midpoint). */
export function levelItems(points: Pt[], start: string, direction: LevelDirection): LevelItem[] {
  const names = discNames(points.length, start, direction)
  const items: LevelItem[] = []
  points.forEach((p, k) => {
    const name = names[k]
    if (!name) return
    items.push({ label: name, kind: 'disc', x: p.x, y: p.y })
    const next = points[k + 1]
    const nextName = names[k + 1]
    if (next && nextName) {
      // The shared vertebra of two neighbouring discs: "L6–L7" and "L5–L6" share L6.
      const [a1, a2] = name.split('–')
      const [b1, b2] = nextName.split('–')
      const body = [a1, a2].find((v) => v === b1 || v === b2)
      if (body) items.push({ label: `${body} gövdesi`, kind: 'body', x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 })
    }
  })
  return items
}

/** Marks sent to the report: every disc (normal or lesion) and only the bodies marked as lesion. */
export function levelMarks(items: LevelItem[], lesion: ReadonlySet<string>): FigureMark[] {
  return items
    .filter((it) => it.kind === 'disc' || lesion.has(it.label))
    .map((it) => ({ x: Math.round(it.x), y: Math.round(it.y), label: it.label, lesion: lesion.has(it.label) }))
}
