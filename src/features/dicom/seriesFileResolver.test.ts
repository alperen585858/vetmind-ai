import { describe, expect, it } from 'vitest'
import type { DicomFramePreview } from '../../shared/lib/dicomPreview'
import { rememberDicomSource } from '../../shared/lib/dicomSourceFile'
import { createSeriesFileResolver } from './seriesFileResolver'

function file(path: string) {
  const f = new File(['bytes'], path.split('/').pop()!)
  Object.defineProperty(f, 'webkitRelativePath', { value: path })
  return f
}
function frame(fileName: string, extra: Partial<DicomFramePreview> = {}): DicomFramePreview {
  return { fileName, ok: true, ...extra }
}

describe('series file resolution', () => {
  it('prefers the full relative path over the first shared basename', () => {
    const a = file('T1/IM000001.dcm'), b = file('T2/IM000001.dcm')
    const resolve = createSeriesFileResolver([a, b], [])
    expect(resolve.forFrame(frame(a.name, { relativePath: 'T2/IM000001.dcm' }))).toBe(b)
    expect(resolve.forInstance({ filename: 'T1/IM000001.dcm' })).toBe(a)
    expect(resolve.forInstance({ filename: a.name })).toBeUndefined()
  })
  it('does not prefer a root file over a folder file with the same basename', () => {
    const a = file('same.dcm'), b = file('folder/same.dcm')
    expect(createSeriesFileResolver([a, b], []).forInstance({ filename: a.name })).toBeUndefined()
  })
  it('matches a backend SOP and series to the original file', () => {
    const a = file('T1/IM000001.dcm'), b = file('T2/IM000001.dcm')
    const af = frame(a.name, { sopInstanceUid: 'A', seriesInstanceUid: 'T1' })
    const bf = frame(b.name, { sopInstanceUid: 'B', seriesInstanceUid: 'T2' })
    rememberDicomSource(af, a); rememberDicomSource(bf, b)
    const resolve = createSeriesFileResolver([a, b], [af, bf])
    expect(resolve.forInstance({ filename: a.name, sop_instance_uid: 'A' }, 'T1')).toBe(a)
    expect(resolve.forInstance({ filename: b.name, sop_instance_uid: 'B' }, 'T2')).toBe(b)
  })
  it('treats duplicate SOPs in one series as ambiguous but multiframe previews as one source', () => {
    const a = file('a.dcm'), b = file('b.dcm')
    const af = frame(a.name, { sopInstanceUid: 'same', seriesInstanceUid: 'S' })
    const bf = frame(b.name, { sopInstanceUid: 'same', seriesInstanceUid: 'S' })
    rememberDicomSource(af, a); rememberDicomSource(bf, b)
    expect(createSeriesFileResolver([a, b], [af, bf]).forInstance({ sop_instance_uid: 'same' }, 'S')).toBeUndefined()
    expect(createSeriesFileResolver([a], [af, af]).forInstance({ sop_instance_uid: 'same' }, 'S')).toBe(a)
  })
  it('never reconnects an old frame to a replacement with the same name', () => {
    const old = file('scan.dcm'), replacement = file('scan.dcm')
    const f = frame(old.name)
    rememberDicomSource(f, old)
    expect(createSeriesFileResolver([replacement], [f]).forFrame(f)).toBeUndefined()
  })
  it('rejects a filename fallback when known tags disagree', () => {
    const a = file('scan.dcm')
    const f = frame(a.name, { sopInstanceUid: 'new', seriesInstanceUid: 'new-series' })
    expect(createSeriesFileResolver([a], [f]).forInstance({ filename: a.name, sop_instance_uid: 'old' }, 'old-series')).toBeUndefined()
  })
  it('keeps unique legacy filename resolution and rejects missing paths', () => {
    const a = file('scan.dcm'), resolve = createSeriesFileResolver([a], [])
    expect(resolve.forFrame(frame(a.name))).toBe(a)
    expect(resolve.forFrame(frame(a.name, { relativePath: 'missing/scan.dcm' }))).toBeUndefined()
  })
})


it('separates an identical SOP appearing in different series', () => {
  const a = file('T1/shared.dcm'), b = file('T2/shared.dcm')
  const af = frame(a.name, { sopInstanceUid: 'shared', seriesInstanceUid: 'T1' })
  const bf = frame(b.name, { sopInstanceUid: 'shared', seriesInstanceUid: 'T2' })
  rememberDicomSource(af, a); rememberDicomSource(bf, b)
  const resolve = createSeriesFileResolver([a, b], [af, bf])
  expect(resolve.forInstance({ sop_instance_uid: 'shared' }, 'T1')).toBe(a)
  expect(resolve.forInstance({ sop_instance_uid: 'shared' }, 'T2')).toBe(b)
  expect(resolve.forInstance({ sop_instance_uid: 'shared' })).toBeUndefined()
})

it('resolves a large same-name selection without discarding any source identity', () => {
  const files = Array.from({ length: 1000 }, (_, i) => file(`series-${i}/same.dcm`))
  const frames = files.map((source, i) => {
    const f = frame(source.name, { sopInstanceUid: `sop-${i}`, seriesInstanceUid: `series-${i}` })
    rememberDicomSource(f, source)
    return f
  })
  const resolve = createSeriesFileResolver(files, frames)
  for (let i = 0; i < files.length; i++) {
    expect(resolve.forInstance({ filename: 'same.dcm', sop_instance_uid: `sop-${i}` }, `series-${i}`)).toBe(files[i])
  }
})
