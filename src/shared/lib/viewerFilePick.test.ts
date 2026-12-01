import { describe, expect, it } from 'vitest'
import { needsSmartPick, pickViewerFiles } from './viewerFilePick'
import type { DicomStudyMeta } from '../types'

const inst = (sop: string) => ({ sop_instance_uid: sop, filename: `${sop}.dcm`, has_pixel_data: true, pixel_data_analyzed: false })
const study = {
  schema_version: '1',
  study_instance_uid: 'st',
  series: [
    { series_instance_uid: 'A', instances: ['a1', 'a2', 'a3'].map(inst) },
    { series_instance_uid: 'B', instances: ['b1', 'b2'].map(inst) },
    { series_instance_uid: 'C', instances: ['c1', 'c2'].map(inst) },
  ],
} as DicomStudyMeta
const files = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'c2'].map((s) => ({ filename: `${s}.dcm` }))

describe('pickViewerFiles', () => {
  it('loads everything when it fits', () => {
    expect(pickViewerFiles(files, study, ['c2'], 10)).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('takes the first files when nothing is marked', () => {
    expect(pickViewerFiles(files, study, [], 4)).toEqual([0, 1, 2, 3])
    expect(pickViewerFiles(files, null, ['c2'], 4)).toEqual([0, 1, 2, 3])
  })

  it('puts the whole marked series in first, then fills in upload order', () => {
    // Series C is marked; it would be cut off by a plain "first 4".
    expect(pickViewerFiles(files, study, ['c2'], 4)).toEqual([0, 1, 5, 6])
  })

  it('knows when a smarter pick is worth a reload', () => {
    expect(needsSmartPick(study, ['c2'], 4)).toBe(true)
    expect(needsSmartPick(study, ['c2'], 10)).toBe(false)
    expect(needsSmartPick(study, [], 4)).toBe(false)
  })
})
