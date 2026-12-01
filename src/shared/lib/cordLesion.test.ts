import { describe, expect, it } from 'vitest'
import { computeCordLesion, levelLabel, levelSpan, MYELOMALACIA_RATIO, SPINE_LEVELS } from './cordLesion'

const P = (x: number, y: number) => ({ x, y })

describe('computeCordLesion', () => {
  it('needs all four points', () => {
    expect(computeCordLesion([P(0, 0), P(0, 10), P(0, 0)])).toBeNull()
  })

  it('measures the lesion and its L2 ratio in mm', () => {
    // lesion 300 px, L2 50 px at 0.5 mm/px → 150 mm and 25 mm
    const r = computeCordLesion([P(0, 0), P(300, 0), P(0, 0), P(50, 0)], [0.5, 0.5])!
    expect(r.lesionLength).toBe(150)
    expect(r.l2Length).toBe(25)
    expect(r.ratio).toBe(6)
    expect(r.calibrated).toBe(true)
    expect(r.myelomalaciaRisk).toBe(true)
  })

  it('keeps the ratio without pixel spacing and flags no risk for short lesions', () => {
    const r = computeCordLesion([P(0, 0), P(0, 100), P(0, 0), P(0, 50)])!
    expect(r.calibrated).toBe(false)
    expect(r.ratio).toBe(2)
    expect(r.ratio).toBeLessThan(MYELOMALACIA_RATIO)
    expect(r.myelomalaciaRisk).toBe(false)
  })

  it('rejects a zero-length L2', () => {
    expect(computeCordLesion([P(0, 0), P(0, 100), P(5, 5), P(5, 5)])).toBeNull()
  })
})

describe('spine levels', () => {
  it('runs C1 to S3 in order', () => {
    expect(SPINE_LEVELS[0]).toBe('C1')
    expect(SPINE_LEVELS.indexOf('T13') + 1).toBe(SPINE_LEVELS.indexOf('L1'))
  })

  it('counts segments inclusively and labels spans', () => {
    expect(levelSpan('T12', 'L5')).toBe(7)
    expect(levelSpan('L5', 'T12')).toBeNull()
    expect(levelLabel('T12', 'L5')).toBe('T12–L5')
    expect(levelLabel('L2', 'L2')).toBe('L2')
    expect(levelLabel('', '')).toBe('')
  })
})
