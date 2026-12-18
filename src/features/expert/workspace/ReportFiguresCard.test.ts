import { describe, expect, it } from 'vitest'
import { isInPanels, withFieldOfView, withKeyImage, withSpecItems, withSpecTitle } from './ReportFiguresCard'
import type { ReportFigureSpec } from '../../../shared/types/report'

const item = (sop: string) => ({ sop_instance_uid: sop })

describe('figure spec helpers', () => {
  it('puts the level map first and panels in order', () => {
    let specs: ReportFigureSpec[] = []
    specs = withSpecItems(specs, 'panel', 'panel', [item('a')])
    specs = withSpecItems(specs, 'panel2', 'panel', [item('b')])
    specs = withSpecItems(specs, 'levelmap', 'level_map', [item('c')])
    expect(specs.map((s) => s.figure_id)).toEqual(['levelmap', 'panel', 'panel2'])
  })

  it('keeps the title and position when items change, drops empty specs', () => {
    let specs = withSpecItems([], 'panel', 'panel', [item('a')])
    specs = withSpecItems(specs, 'panel2', 'panel', [item('b')])
    specs = withSpecTitle(specs, 'panel', '  T2A transvers görüntüler ')
    specs = withSpecItems(specs, 'panel', 'panel', [item('a'), item('d')])
    expect(specs[0]).toMatchObject({ figure_id: 'panel', title: 'T2A transvers görüntüler' })
    expect(specs[0].items).toHaveLength(2)
    expect(withSpecItems(specs, 'panel', 'panel', []).map((s) => s.figure_id)).toEqual(['panel2'])
  })
})

describe('withFieldOfView', () => {
  it('sets the imaged-field limits on the level map only', () => {
    const specs: ReportFigureSpec[] = [
      { figure_id: 'levelmap', kind: 'level_map', items: [item('a')] },
      { figure_id: 'panel', kind: 'panel', items: [item('b')] },
    ]
    const next = withFieldOfView(specs, 'T2', 'L7')
    expect(next[0]).toMatchObject({ field_cranial: 'T2', field_caudal: 'L7', items: [item('a')] })
    expect(next[1]).toEqual(specs[1])
  })
})

describe('withKeyImage (#411)', () => {
  it('fills the first panel with room, then starts the next, and stops when all are full', () => {
    let specs: ReportFigureSpec[] = [{ figure_id: 'levelmap', kind: 'level_map', items: [item('s0')] }]
    for (let i = 0; i < 16; i++) specs = withKeyImage(specs, item(`s${i}`))!
    expect(specs.map((s) => [s.figure_id, s.items.length])).toEqual([['levelmap', 1], ['panel', 4], ['panel2', 4], ['panel3', 4], ['panel4', 4]])
    expect(withKeyImage(specs, item('one-more'))).toBeNull()
  })

  it('adds a slice once; another frame of the same file is another image', () => {
    const specs = withKeyImage([], { sop_instance_uid: 'a', frame_index: 0 })!
    expect(withKeyImage(specs, item('a'))).toBe(specs)
    expect(isInPanels(specs, { sop_instance_uid: 'a', frame_index: 3 })).toBe(false)
  })
})
