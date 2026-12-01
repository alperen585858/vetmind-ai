/**
 * Spinal cord lesion length on a sagittal MR (T2 / STIR), from four clicked points.
 *
 * Points, in click order (native image pixels):
 *   1–2  lesion:  cranial end → caudal end of the intramedullary signal change
 *   3–4  L2 body: cranial endplate → caudal endplate of the L2 vertebral body
 *
 * The lesion / L2 ratio corrects for body size, so it works even without pixel spacing.
 * In dogs with acute myelopathy a T2 hyperintensity longer than about six L2 body lengths
 * has been linked with progressive myelomalacia (Okada et al. 2010). The result is a
 * measurement aid for the radiologist, not a diagnosis.
 */

import { distance, type Point } from './vhs'

export type { Point }

export const CORD_POINT_COUNT = 4
export const CORD_STEP_KEYS = ['lesionStart', 'lesionEnd', 'l2Start', 'l2End'] as const
/** Lesion / L2 ratio at or above which the report warns about progressive myelomalacia. */
export const MYELOMALACIA_RATIO = 6

export const SPINE_LEVELS: readonly string[] = [
  ...Array.from({ length: 7 }, (_, i) => `C${i + 1}`),
  ...Array.from({ length: 13 }, (_, i) => `T${i + 1}`),
  ...Array.from({ length: 7 }, (_, i) => `L${i + 1}`),
  'S1',
  'S2',
  'S3',
]

export type CordLesionResult = {
  /** Lesion length in mm when calibrated, else in pixels. */
  lesionLength: number
  l2Length: number
  /** Lesion length in L2 body lengths. */
  ratio: number
  calibrated: boolean
  myelomalaciaRisk: boolean
}

const round1 = (n: number) => Math.round(n * 10) / 10

export function computeCordLesion(points: Point[], spacingMm?: [number, number]): CordLesionResult | null {
  if (points.length < CORD_POINT_COUNT) return null
  const [a, b, c, d] = points as [Point, Point, Point, Point]
  const lesion = distance(a, b, spacingMm)
  const l2 = distance(c, d, spacingMm)
  if (l2 < 1e-6 || lesion < 1e-6) return null
  const ratio = lesion / l2
  return {
    lesionLength: round1(lesion),
    l2Length: round1(l2),
    ratio: round1(ratio),
    calibrated: Boolean(spacingMm),
    myelomalaciaRisk: ratio >= MYELOMALACIA_RATIO,
  }
}

/** Number of vertebral segments a level span covers (inclusive), or null if unknown/reversed. */
export function levelSpan(cranial: string, caudal: string): number | null {
  const i = SPINE_LEVELS.indexOf(cranial)
  const j = SPINE_LEVELS.indexOf(caudal)
  if (i < 0 || j < 0 || j < i) return null
  return j - i + 1
}

export function levelLabel(cranial: string, caudal: string): string {
  if (!cranial && !caudal) return ''
  if (!caudal || cranial === caudal) return cranial || caudal
  if (!cranial) return caudal
  return `${cranial}–${caudal}`
}
