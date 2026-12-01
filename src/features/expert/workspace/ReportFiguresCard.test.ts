import { describe, expect, it } from 'vitest'
import { withFieldOfView, withSpecItems, withSpecTitle } from './ReportFiguresCard'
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
