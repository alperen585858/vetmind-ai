import { describe, expect, it } from 'vitest'
import { ANGLE_IDLE, angleClick, angleDegrees, angleMove } from './angleTool'

describe('angle tool (#216)', () => {
  it('keeps three clicked points when the pointer moves between clicks', () => {
    let s = angleClick(ANGLE_IDLE, { x: 10, y: 10 })
    s = angleMove(s, { x: 30, y: 10 })
    s = angleMove(s, { x: 50, y: 10 })
    s = angleClick(s, { x: 50, y: 10 })
    expect(s.placed).toBe(2)
    expect(angleDegrees(s)).toBeNull()
    s = angleMove(s, { x: 50, y: 30 })
    expect(s.points?.b).toEqual({ x: 50, y: 10 })
    s = angleClick(s, { x: 50, y: 50 })
    expect(s.points).toEqual({ a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, c: { x: 50, y: 50 } })
    expect(angleDegrees(s)).toBeCloseTo(90)
  })

  it('ignores moves after the angle is done and restarts on the next click', () => {
    let s = angleClick(angleClick(angleClick(ANGLE_IDLE, { x: 0, y: 0 }), { x: 1, y: 0 }), { x: 1, y: 1 })
    const done = angleMove(s, { x: 9, y: 9 })
    expect(done).toBe(s)
    s = angleClick(done, { x: 5, y: 5 })
    expect(s).toEqual({ points: { a: { x: 5, y: 5 }, b: { x: 5, y: 5 } }, placed: 1 })
  })
})
