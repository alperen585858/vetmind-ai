import { describe, expect, it } from 'vitest'
import type { ViewerMark } from '../api/marks'
import { angleMark, arrowMark, cordMark, distanceMark, keyMark, marksAsNotches, marksOnSlice, ownKeyImage, vhsMark } from './viewerMarks'

const slice = { sopInstanceUid: '1.2.3', frameIndex: 2 }

describe('viewer marks', () => {
  it('keeps a finished distance with its slice and value, not a click', () => {
    expect(distanceMark(slice, { x: 0, y: 0 }, { x: 30, y: 40 }, 12.345, '12.3 mm')).toEqual({
      kind: 'distance',
      sop_instance_uid: '1.2.3',
      frame_index: 2,
      points: [{ x: 0, y: 0 }, { x: 30, y: 40 }],
      value: 12.3,
      unit: 'mm',
      label: '12.3 mm',
    })
    expect(distanceMark(slice, { x: 0, y: 0 }, { x: 2, y: 1 }, 0.5, '0.5 mm')).toBeNull()
    const uncalibrated = distanceMark({ sopInstanceUid: 'x' }, { x: 0, y: 0 }, { x: 50, y: 0 }, null, '50.0 px')
    expect(uncalibrated).toMatchObject({ value: null, unit: null, frame_index: 0 })
  })

  it('keeps an angle only once it has a value', () => {
    expect(angleMark(slice, { x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }, 90.04)).toMatchObject({ value: 90, unit: 'deg', label: '90.0°' })
    expect(angleMark(slice, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, null)).toBeNull()
  })

  it('keeps VHS and cord only with all their points', () => {
    expect(vhsMark(slice, [{ x: 0, y: 0 }], 'canine')).toBeNull()
    expect(cordMark(slice, [{ x: 0, y: 0 }])).toBeNull()
    const vhs = vhsMark(
      slice,
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -40 }, { x: 50, y: 40 }, { x: 0, y: 200 }, { x: 100, y: 200 }],
      'canine',
    )
    expect(vhs).toMatchObject({ kind: 'vhs', unit: 'vhs' })
    expect(vhs?.points).toHaveLength(6)
    const cord = cordMark(slice, [{ x: 0, y: 0 }, { x: 0, y: 60 }, { x: 10, y: 0 }, { x: 10, y: 20 }])
    expect(cord).toMatchObject({ kind: 'cord', value: 3, unit: 'ratio', label: '3.00 × L2' })
  })

  it('keeps an arrow with its colour', () => {
    expect(arrowMark(slice, { x: 4, y: 5 }, 'red')).toMatchObject({ kind: 'arrow', points: [{ x: 4, y: 5 }], color: 'red' })
  })

  it('shows a mark only on its own slice and frame', () => {
    const mark = (sop: string, frame: number) =>
      ({ ...arrowMark({ sopInstanceUid: sop, frameIndex: frame }, { x: 0, y: 0 }, 'red'), mark_id: `${sop}-${frame}`, author_subject: 'a', created_at: '' }) as ViewerMark
    const marks = [mark('1.2.3', 2), mark('1.2.3', 0), mark('9', 2)]
    expect(marksOnSlice(marks, slice).map((m) => m.mark_id)).toEqual(['1.2.3-2'])
    expect(marksOnSlice(marks, { sopInstanceUid: '1.2.3' }).map((m) => m.mark_id)).toEqual(['1.2.3-0'])
    expect(marksOnSlice(marks, null)).toEqual([])
  })

  it('names a key image by its series and number, and finds the reader\'s own (#411)', () => {
    expect(keyMark(slice, ' T2 SAG ', 12)).toMatchObject({ kind: 'key', points: [], label: 'T2 SAG · #12', frame_index: 2 })
    expect(keyMark(slice).label).toBe('')
    const key = (id: string, author: string) => ({ ...keyMark(slice, 'T2', 1), mark_id: id, author_subject: author, created_at: '' }) as ViewerMark
    const marks = [key('a', 'other'), key('b', 'me')]
    expect(ownKeyImage(marks, slice, 'me')?.mark_id).toBe('b')
    expect(ownKeyImage([marks[0]!], slice, 'me')).toBeNull()
    expect(ownKeyImage(marks, null, 'me')).toBeNull()
    expect(marksAsNotches(marks, (m) => m.label)[0]).toEqual({ sop: '1.2.3', label: 'T2 · #1', tone: 'vet', evidenceId: 'mark-a' })
  })
})
