import { describe, expect, it } from 'vitest'
import { validateDicomSelectionSync } from './dicomFolder'
import { countSeries, summarizeSelection } from './dicomIntakeSummary'

function file(name: string, size = 1024, type = 'application/dicom'): File {
  const f = new File([new Uint8Array(4)], name, { type, lastModified: 1 })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('summarizeSelection', () => {
  it('groups skipped files by reason, actionable reasons first', () => {
    const summary = summarizeSelection(3, [
      { name: 'a.dcm', reason: 'duplicate' },
      { name: 'b.dcm', reason: 'not_dicom', detail: 'DICM yok' },
      { name: '(2 dosya)', reason: 'not_dicom', count: 2 },
      { name: 'c.dcm', reason: 'oversized_file' },
    ])
    expect(summary.added).toBe(3)
    expect(summary.skipped).toBe(5)
    expect(summary.groups.map((g) => [g.reason, g.count])).toEqual([
      ['not_dicom', 3],
      ['oversized_file', 1],
      ['duplicate', 1],
    ])
    // Grouped placeholder rows carry no file name of their own.
    expect(summary.groups[0]!.names).toEqual(['b.dcm'])
  })

  it('reports nothing skipped for a clean selection', () => {
    expect(summarizeSelection(2, [])).toEqual({ added: 2, skipped: 0, groups: [] })
  })

  it('does not report hidden system files such as .DS_Store', () => {
    const result = validateDicomSelectionSync([file('scan.dcm'), file('.DS_Store', 10, '')])
    expect(summarizeSelection(1, result.rejected)).toEqual({ added: 1, skipped: 0, groups: [] })
  })

  it('counts every file the extension filter dropped', () => {
    const result = validateDicomSelectionSync([file('scan.dcm'), file('notes.txt', 10, 'text/plain'), file('photo.jpg', 10, 'image/jpeg')])
    const summary = summarizeSelection(result.accepted.length, result.rejected)
    expect(summary).toMatchObject({ added: 1, skipped: 2 })
    expect(summary.groups[0]!.names).toEqual(['notes.txt', 'photo.jpg'])
  })
})

describe('countSeries', () => {
  it('counts distinct series, using the description when the UID is missing', () => {
    expect(
      countSeries([
        { seriesInstanceUid: '1.1' },
        { seriesInstanceUid: '1.1' },
        { seriesInstanceUid: '1.2' },
        { seriesDescription: 'T2 SAG' },
        {},
      ]),
    ).toBe(3)
  })
})
