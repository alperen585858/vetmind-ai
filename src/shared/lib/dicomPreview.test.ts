import { parseDicom } from 'dicom-parser'
import { describe, expect, it } from 'vitest'
import {
  decodeJpegLosslessFrame,
  frameSortKey,
  groupFramesBySeries,
  roiStats,
  sortFramesSpatially,
  type DicomFramePreview,
} from './dicomPreview'

function frame(partial: Partial<DicomFramePreview> & { fileName: string }): DicomFramePreview {
  return {
    ok: true,
    rows: 4,
    cols: 4,
    pixels: Float32Array.from({ length: 16 }, (_, i) => i),
    ...partial,
  }
}

describe('sortFramesSpatially', () => {
  it('orders by ImagePositionPatient Z when present', () => {
    const frames = [
      frame({ fileName: 'a.dcm', sopInstanceUid: '1', imagePositionPatient: [0, 0, 10], instanceNumber: 99 }),
      frame({ fileName: 'b.dcm', sopInstanceUid: '2', imagePositionPatient: [0, 0, 2], instanceNumber: 1 }),
      frame({ fileName: 'c.dcm', sopInstanceUid: '3', imagePositionPatient: [0, 0, 5], instanceNumber: 50 }),
    ]
    const sorted = sortFramesSpatially(frames)
    expect(sorted.map((f) => f.fileName)).toEqual(['b.dcm', 'c.dcm', 'a.dcm'])
  })

  it('falls back to InstanceNumber without inventing IPP', () => {
    const frames = [
      frame({ fileName: 'a.dcm', instanceNumber: 3 }),
      frame({ fileName: 'b.dcm', instanceNumber: 1 }),
    ]
    expect(sortFramesSpatially(frames).map((f) => f.fileName)).toEqual(['b.dcm', 'a.dcm'])
    expect(frameSortKey(frames[0]!)[0]).toBe(2)
  })
})

describe('groupFramesBySeries', () => {
  it('groups by series UID and keeps spatial order inside series', () => {
    const frames = [
      frame({
        fileName: 's1b.dcm',
        seriesInstanceUid: 'ser-1',
        seriesDescription: 'T2',
        imagePositionPatient: [0, 0, 4],
      }),
      frame({
        fileName: 's2.dcm',
        seriesInstanceUid: 'ser-2',
        seriesDescription: 'T1',
        imagePositionPatient: [0, 0, 1],
      }),
      frame({
        fileName: 's1a.dcm',
        seriesInstanceUid: 'ser-1',
        seriesDescription: 'T2',
        imagePositionPatient: [0, 0, 1],
      }),
    ]
    const groups = groupFramesBySeries(frames)
    expect(groups).toHaveLength(2)
    const t2 = groups.find((g) => g.key === 'ser-1')!
    expect(t2.frames.map((f) => f.fileName)).toEqual(['s1a.dcm', 's1b.dcm'])
  })
})

describe('roiStats', () => {
  it('computes mean/min/max over ROI without inventing calibration', () => {
    const pixels = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const f = frame({ fileName: 'r.dcm', rows: 3, cols: 3, pixels })
    const stats = roiStats(f, 0, 0, 1, 1)
    expect(stats).not.toBeNull()
    expect(stats!.count).toBe(4)
    expect(stats!.min).toBe(1)
    expect(stats!.max).toBe(5)
    expect(stats!.mean).toBeCloseTo(3)
  })
})

// Synthetic 6x5 16-bit MR, JPEG Lossless SV1 (made by backend/tests/jpeg_lossless_fixture.py).
const JPEG_LOSSLESS_DICOM =
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABESUNNAgAAAFVMBADQAAAA' +
  'AgABAE9CAAACAAAAAAECAAIAVUkaADEuMi44NDAuMTAwMDguNS4xLjQuMS4xLjQAAgADAFVJQAAxLjIuODI2LjAuMS4zNjgw' +
  'MDQzLjguNDk4LjY3NjkwOTg3MjQwNzA0ODU4NTAyNjM2MzAwODYxODY5MTMyMDgzAgAQAFVJFgAxLjIuODQwLjEwMDA4LjEu' +
  'Mi40LjcwAgASAFVJHAAxLjIuODI2LjAuMS4zNjgwMDQzLjguNDk4LjEAAgATAFNIDgBQWURJQ09NIDMuMC4yIAgAFgBVSRoA' +
  'MS4yLjg0MC4xMDAwOC41LjEuNC4xLjEuNAAIABgAVUlAADEuMi44MjYuMC4xLjM2ODAwNDMuOC40OTguNjc2OTA5ODcyNDA3' +
  'MDQ4NTg1MDI2MzYzMDA4NjE4NjkxMzIwODMIAGAAQ1MCAE1SEAAQAFBOBABBTk9OEAAgAExPBABBTk9OKAACAFVTAgABACgA' +
  'BABDUwwATU9OT0NIUk9NRTIgKAAQAFVTAgAGACgAEQBVUwIABQAoAAABVVMCABAAKAABAVVTAgAQACgAAgFVUwIADwAoAAMB' +
  'VVMCAAAA4H8QAE9CAAD//////v8A4AQAAAAAAAAA/v8A4HIAAAD/2P/DAAsQAAYABQEBEQD/xAAkAAAAAAARAAAAAAAAAAAA' +
  'AAAAAQIDBAUGBwgJCgsMDQ4PEP/aAAgBAQABAAB4BjNKaU0ppUXJpTSmlNKi5NKaVmwDCyUXJpTSmlNKi5UW6uSNKaVFyaU0' +
  'ppTS/wD/2QD+/93gAAAAAA=='
const JPEG_LOSSLESS_PIXELS = [
  100, 137, 174, 211, 248, 285, 322, 359, 396, 433, 470, 507, 544, 4000, 618, 655, 692, 729, 766, 803,
  840, 0, 914, 951, 988, 1025, 1062, 1099, 1136, 1173,
]

describe('decodeJpegLosslessFrame', () => {
  it('decodes JPEG Lossless PixelData to the original samples', async () => {
    const bytes = Uint8Array.from(atob(JPEG_LOSSLESS_DICOM), (c) => c.charCodeAt(0))
    const decoded = await decodeJpegLosslessFrame(parseDicom(bytes))
    expect(decoded).toBeDefined()
    const samples = new Uint16Array(decoded!.buffer, decoded!.byteOffset, decoded!.byteLength / 2)
    expect(Array.from(samples)).toEqual(JPEG_LOSSLESS_PIXELS)
  })

  it('leaves uncompressed files to the raw path', async () => {
    const explicitLe = {
      string: (t: string) => (t === 'x00020010' ? '1.2.840.10008.1.2.1' : undefined),
      elements: { x7fe00010: { dataOffset: 0, length: 60 } },
    } as unknown as ReturnType<typeof parseDicom>
    await expect(decodeJpegLosslessFrame(explicitLe)).resolves.toBeUndefined()
  })
})
