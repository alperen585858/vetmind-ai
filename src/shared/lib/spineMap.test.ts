import { describe, expect, it } from 'vitest'
import { buildSpineMap, levelMentions, reportSentences } from './spineMap'
import type { ReportFigureSpec } from '../types/report'

const seg = (map: ReturnType<typeof buildSpineMap>, id: string) => map.segments.find((s) => s.id === id)

describe('levelMentions', () => {
  it('reads levels, ranges and discs', () => {
    expect(levelMentions('T12–L5 arasında sinyal artışı')).toEqual([{ from: 'T12', to: 'L5' }])
    expect(levelMentions('L1-2 disk aralığı')).toEqual([{ from: 'L1', to: 'L2' }])
    expect(levelMentions('L2 omur gövdesi')).toEqual([{ from: 'L2', to: null }])
  })

  it('does not take MR weightings for vertebrae', () => {
    expect(levelMentions('T2A ve STIR görüntülerde sinyal artışı')).toEqual([])
    expect(levelMentions('T2 ağırlıklı sagittal görüntüler')).toEqual([])
    expect(levelMentions('T1 kontrast sonrası serilerde')).toEqual([])
    expect(levelMentions('T2 omur gövdesi olağan')).toEqual([{ from: 'T2', to: null }])
  })
})

describe('reportSentences', () => {
  it('splits lines and sentences and drops citation markers', () => {
    expect(reportSentences(['Omurilik:\nT12–L1 sinyal artışı [F1]. L3 olağan.\n- Bası yok'])).toEqual([
      'Omurilik:',
      'T12–L1 sinyal artışı.',
      'L3 olağan.',
      'Bası yok',
    ])
  })
})

describe('buildSpineMap', () => {
  const levelMap: ReportFigureSpec = {
    figure_id: 'levelmap',
    kind: 'level_map',
    items: [
      {
        sop_instance_uid: 'sag-1',
        marks: [
          { x: 1, y: 1, label: 'T12–T13', lesion: true },
          { x: 1, y: 2, label: 'L1–L2', lesion: false },
          { x: 1, y: 3, label: 'L2 gövdesi', lesion: true },
        ],
      },
    ],
  }

  it('colours levels from the level map and links their slice', () => {
    const map = buildSpineMap({ figureSpecs: [levelMap], texts: [], region: 'THORACOLUMBAR' })
    expect(seg(map, 'T12–T13')).toMatchObject({ kind: 'disc', state: 'lesion', slices: [{ sop: 'sag-1' }] })
    expect(seg(map, 'L1–L2')?.state).toBe('normal')
    expect(seg(map, 'L2')).toMatchObject({ kind: 'body', state: 'lesion' })
    expect(map.segments[0].id).toBe('T1')
    expect(map.segments[map.segments.length - 1]?.id).toBe('S1')
  })

  it('turns a multi-level finding into a span and keeps negatives apart', () => {
    const map = buildSpineMap({
      figureSpecs: [],
      texts: ['T12–L5 arasında omurilik içi sinyal artışı. T10–T11 disk aralığı olağan.'],
      region: 'THORACOLUMBAR',
    })
    expect(map.spans).toEqual([{ from: 'T12', to: 'L5', sentence: 'T12–L5 arasında omurilik içi sinyal artışı.' }])
    expect(seg(map, 'L3')?.state).toBe('mentioned')
    expect(seg(map, 'T10–T11')?.state).toBe('normal')
    expect(seg(map, 'T10–T11')?.sentences).toEqual(['T10–T11 disk aralığı olağan.'])
  })

  it('a radiologist lesion mark outranks a text mention', () => {
    const map = buildSpineMap({ figureSpecs: [levelMap], texts: ['T12–T13 düzeyinde olağan görünüm.'] })
    expect(seg(map, 'T12–T13')?.state).toBe('lesion')
  })
})
