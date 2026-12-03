import { describe, expect, it } from 'vitest'
import { groupListingBySeries, UNMATCHED_SERIES } from './seriesListing'

const f = (index: number, series?: string, desc?: string, instance?: number) => ({
  index,
  filename: `f${index}.dcm`,
  size_bytes: 1,
  content_kind: 'dicom',
  series_instance_uid: series ?? null,
  series_description: desc ?? null,
  instance_number: instance ?? null,
})

describe('groupListingBySeries', () => {
  it('returns null when the backend sent no series info (older backend)', () => {
    expect(groupListingBySeries([f(0), f(1)])).toBeNull()
  })

  it('lists every series with all its files, in upload order', () => {
    const groups = groupListingBySeries([f(0, 'A', 'T2', 1), f(1, 'B', '+C T1', 1), f(2, 'A', 'T2', 2), f(3, 'B', '+C T1', 2)])!
    expect(groups.map((g) => [g.key, g.label, g.positions])).toEqual([
      ['A', 'T2', [0, 2]],
      ['B', '+C T1', [1, 3]],
    ])
  })

  it('orders files inside a series by InstanceNumber, missing numbers last', () => {
    const groups = groupListingBySeries([f(0, 'A', 'T2', 3), f(1, 'A', 'T2'), f(2, 'A', 'T2', 1), f(3, 'A', 'T2', 2)])!
    expect(groups[0]!.positions).toEqual([2, 3, 0, 1])
  })

  it('keeps unmatched files in their own group at the end', () => {
    const groups = groupListingBySeries([f(0), f(1, 'A', 'T2', 1)])!
    expect(groups.map((g) => g.key)).toEqual(['A', UNMATCHED_SERIES])
    expect(groups[1]!.label).toBeNull()
  })

  it('does not cap a series: a 271-file study keeps every file listed', () => {
    const files = Array.from({ length: 271 }, (_, i) => f(i, `S${i % 13}`, `Seri ${i % 13}`, Math.floor(i / 13) + 1))
    const groups = groupListingBySeries(files)!
    expect(groups).toHaveLength(13)
    expect(groups.reduce((n, g) => n + g.positions.length, 0)).toBe(271)
  })
})
