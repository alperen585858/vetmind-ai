import type { AnglePoints } from './MeasurementLayer'

type Pt = { x: number; y: number }

/**
 * Angle tool: click A, click B (vertex), click C. `placed` counts clicked points; pointer moves
 * only draw a preview of the next point and never advance the stage.
 */
export interface AngleState {
  points: AnglePoints | null
  placed: 0 | 1 | 2 | 3
}

export const ANGLE_IDLE: AngleState = { points: null, placed: 0 }

export function angleClick(s: AngleState, pt: Pt): AngleState {
  if (s.placed === 0 || s.placed === 3 || !s.points) return { points: { a: pt, b: pt }, placed: 1 }
  if (s.placed === 1) return { points: { a: s.points.a, b: pt }, placed: 2 }
  return { points: { a: s.points.a, b: s.points.b, c: pt }, placed: 3 }
}

export function angleMove(s: AngleState, pt: Pt): AngleState {
  if (!s.points) return s
  if (s.placed === 1) return { ...s, points: { a: s.points.a, b: pt } }
  if (s.placed === 2) return { ...s, points: { a: s.points.a, b: s.points.b, c: pt } }
  return s
}

/** Angle ABC in degrees once all three points are placed; null before or when degenerate. */
export function angleDegrees(s: AngleState): number | null {
  if (s.placed !== 3 || !s.points?.c) return null
  const { a, b, c } = s.points
  const v1x = a.x - b.x
  const v1y = a.y - b.y
  const v2x = c.x - b.x
  const v2y = c.y - b.y
  const n1 = Math.hypot(v1x, v1y)
  const n2 = Math.hypot(v2x, v2y)
  if (n1 <= 1e-6 || n2 <= 1e-6) return null
  const cos = (v1x * v2x + v1y * v2y) / (n1 * n2)
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
}
