import { describe, expect, it } from 'vitest'
import { DISCS, discNames, levelItems, levelMarks } from './levelMap'

describe('level map naming', () => {
  it('lists discs from C1–C2 to L7–S1', () => {
    expect(DISCS[0]).toBe('C1–C2')
    expect(DISCS[DISCS.length - 1]).toBe('L7–S1')
    expect(DISCS).toContain('T13–L1')
  })

  it('counts cranially from L7–S1', () => {
    expect(discNames(3, 'L7–S1', 'cranial')).toEqual(['L7–S1', 'L6–L7', 'L5–L6'])
  })

  it('counts caudally and stops past the end', () => {
    expect(discNames(3, 'L6–L7', 'caudal')).toEqual(['L6–L7', 'L7–S1', null])
  })

  it('adds the shared vertebral body between neighbouring discs', () => {
    const items = levelItems([{ x: 0, y: 100 }, { x: 0, y: 80 }], 'L2–L3', 'cranial')
    expect(items.map((i) => i.label)).toEqual(['L2–L3', 'L2 gövdesi', 'L1–L2'])
    expect(items[1]).toMatchObject({ kind: 'body', y: 90 })
  })

  it('reports all discs but only lesion bodies', () => {
    const items = levelItems([{ x: 0, y: 100 }, { x: 0, y: 80 }, { x: 0, y: 60 }], 'L2–L3', 'cranial')
    const marks = levelMarks(items, new Set(['L1–L2', 'L1 gövdesi']))
    expect(marks.map((m) => `${m.label}:${m.lesion}`)).toEqual([
      'L2–L3:false',
      'L1–L2:true',
      'L1 gövdesi:true',
      'T13–L1:false',
    ])
  })
})
