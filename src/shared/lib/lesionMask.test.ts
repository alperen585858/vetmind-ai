import { describe, expect, it } from 'vitest'
import type { LesionMask } from '../api/lesionMasks'
import {
  brush,
  canPaint,
  decodeRuns,
  draftOf,
  EMPTY_DRAFT,
  encodeRuns,
  largestSlice,
  volumeText,
  withSlice,
  type SliceRef,
} from './lesionMask'

const size = { rows: 6, columns: 8 }
const painted = (b: Uint8Array) => b.reduce((n, v) => n + v, 0)
const slice = (sop: string, seriesUid = 's1'): SliceRef => ({ sopInstanceUid: sop, frameIndex: 0, ...size, seriesUid })
const mask = (slices: [string, number[]][]) =>
  ({
    mask_id: 'm1',
    revision: 3,
    label: 'Kitle',
    series_instance_uid: 's1',
    slices: slices.map(([sop, runs]) => ({ sop_instance_uid: sop, frame_index: 0, ...size, runs })),
  }) as unknown as LesionMask

describe('runs', () => {
  it('come back as the same voxels, also at the first and last one', () => {
    const bitmap = Uint8Array.from([1, 1, 0, 0, 1, 0, 1, 1])
    expect(encodeRuns(bitmap)).toEqual([0, 2, 4, 1, 6, 2])
    expect(decodeRuns(encodeRuns(bitmap), 8)).toEqual(bitmap)
    expect(encodeRuns(new Uint8Array(4))).toEqual([])
  })
})

describe('brush', () => {
  it('of size 1 paints exactly the voxel under the pointer', () => {
    const b = new Uint8Array(48)
    brush(b, size, { x: 3.05, y: 2.9 }, { x: 3.05, y: 2.9 }, 1)
    expect(encodeRuns(b)).toEqual([2 * 8 + 3, 1])
  })

  it('leaves no holes along a fast stroke, and erasing the same way removes it', () => {
    const b = new Uint8Array(48)
    brush(b, size, { x: 0.5, y: 1.5 }, { x: 7.5, y: 1.5 }, 1)
    expect(encodeRuns(b)).toEqual([8, 8])
    brush(b, size, { x: 0.5, y: 1.5 }, { x: 7.5, y: 1.5 }, 1, true)
    expect(painted(b)).toBe(0)
  })

  it('stays inside the slice: nothing wraps to the next row', () => {
    const b = new Uint8Array(48)
    brush(b, size, { x: 7.9, y: 0.5 }, { x: 12, y: 0.5 }, 3)
    for (let y = 0; y < size.rows; y++) expect([...b.slice(y * 8, y * 8 + 5)]).toEqual([0, 0, 0, 0, 0])
    expect(painted(b)).toBeGreaterThan(0)
  })
})

describe('draft', () => {
  it('belongs to the series of its first voxel until it is empty again', () => {
    const one = withSlice(EMPTY_DRAFT, slice('a'), [3, 2])
    expect(one.seriesUid).toBe('s1')
    expect(EMPTY_DRAFT.slices.size).toBe(0) // the step before is untouched, so undo can return to it
    const none = withSlice(one, slice('a'), [])
    expect([none.slices.size, none.seriesUid]).toEqual([0, null])
    expect(withSlice(draftOf(mask([['a', [3, 2]]])), slice('a'), []).seriesUid).toBe('s1')
  })
})

it('opens a kept lesion where it is largest', () => {
  expect(largestSlice(mask([['a', [3, 2]], ['b', [0, 4, 8, 4]], ['c', [1, 5]]])).sop_instance_uid).toBe('b')
})

it('writes small volumes in mm³ so they do not read as zero', () => {
  expect(volumeText(280, 'tr')).toBe('0,28 cm³')
  expect(volumeText(6, 'tr')).toBe('6,0 mm³')
  expect(volumeText(12_345, 'en')).toBe('12.35 cm³')
})

it('is offered on MR and CT only', () => {
  expect(['MR', 'ct ', 'XR', 'CR', undefined].map(canPaint)).toEqual([true, true, false, false, false])
})
