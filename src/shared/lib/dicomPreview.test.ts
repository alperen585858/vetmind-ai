import { parseDicom } from 'dicom-parser'
import { describe, expect, it } from 'vitest'
import { asFile, rleFrame16, syntheticDicom, TS } from './__fixtures__/syntheticDicom'
import { setEffectiveSop } from './effectiveSop'
import {
  buildDicomFramePreviews,
  decodeJpegLosslessFrame,
  frameKey,
  frameSortKey,
  groupFramesBySeries,
  renderFrameToCanvas,
  roiStats,
  sortFramesSpatially,
  storedValue,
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

describe('pixel decode (synthetic files)', () => {
  const pixelsOf = async (bytes: Uint8Array, name?: string) => buildDicomFramePreviews(asFile(bytes, name))
  const values = (f: DicomFramePreview) => Array.from(f.pixels ?? [])
  const SAMPLES = [0, 1, 256, 1024, 2048, 4095, 100, 300]

  it('reads Explicit VR Big Endian samples in the right byte order (#206)', async () => {
    const [le] = await pixelsOf(syntheticDicom({ rows: 2, cols: 4, samples: SAMPLES }))
    const [be] = await pixelsOf(syntheticDicom({ rows: 2, cols: 4, samples: SAMPLES, transferSyntax: TS.explicitBe }))
    expect(values(le!)).toEqual(SAMPLES)
    expect(be!.ok).toBe(true)
    expect(values(be!)).toEqual(SAMPLES)
  })

  it('sign-extends signed 12-bit stored values (#207)', async () => {
    const expected = [-2048, -1, 0, 1, 2047, -100, 100, 500]
    const [f] = await pixelsOf(
      syntheticDicom({ rows: 2, cols: 4, bitsStored: 12, pixelRepresentation: 1, samples: expected.map((v) => v & 0xfff) }),
    )
    expect(values(f!)).toEqual(expected)
    const [s16] = await pixelsOf(syntheticDicom({ rows: 1, cols: 2, pixelRepresentation: 1, samples: [-32768, 32767] }))
    expect(values(s16!)).toEqual([-32768, 32767])
  })

  it('ignores bits above BitsStored in unsigned data', () => {
    expect(storedValue(0xf123, 12, 11, false)).toBe(0x123)
    expect(storedValue(0x0800, 12, 11, true)).toBe(-2048)
  })

  it('fails a truncated PixelData instead of padding with zeros (#208)', async () => {
    const [f] = await pixelsOf(syntheticDicom({ rows: 128, cols: 128, pixelBytes: new Array(16).fill(1) }))
    expect(f!.ok).toBe(false)
    expect(f!.error).toMatch(/eksik/i)
  })

  it('decodes every frame of a multi-frame file with its own index (#205)', async () => {
    const frames = await pixelsOf(
      syntheticDicom({ rows: 1, cols: 2, frames: 4, samples: [100, 100, 200, 200, 300, 300, 400, 400] }),
    )
    expect(frames).toHaveLength(4)
    expect(frames.map((f) => f.frameIndex)).toEqual([0, 1, 2, 3])
    expect(frames.map((f) => f.pixels![0])).toEqual([100, 200, 300, 400])
    expect(new Set(frames.map(frameKey)).size).toBe(4)
    expect(sortFramesSpatially([...frames].reverse()).map((f) => f.frameIndex)).toEqual([0, 1, 2, 3])
  })

  it('decodes RLE Lossless (#209)', async () => {
    const samples = [5, 6, 7, 8, 9, 10, 11, 4095]
    const single = await pixelsOf(syntheticDicom({ rows: 2, cols: 4, transferSyntax: TS.rle, fragments: [rleFrame16(samples)] }))
    expect(single[0]!.ok).toBe(true)
    expect(values(single[0]!)).toEqual(samples)
    const flat = [7, 7, 7, 7, 7, 7, 7, 7]
    const two = await pixelsOf(
      syntheticDicom({ rows: 2, cols: 4, frames: 2, transferSyntax: TS.rle, fragments: [rleFrame16(flat), rleFrame16(samples)] }),
    )
    expect(two.map((f) => values(f))).toEqual([flat, samples])
  })

  it('keeps the server-repaired SOP UID when one is given (#217)', async () => {
    const bytes = syntheticDicom({ rows: 1, cols: 1, samples: [1], sopInstanceUid: '1.2.3' })
    const [f] = await buildDicomFramePreviews(asFile(bytes), { sopOverride: '1.2.3.9' })
    expect(f!.sopInstanceUid).toBe('1.2.3.9')
  })
})

describe('renderFrameToCanvas invert (#215)', () => {
  const render = (photometric: string, invert: boolean) => {
    let data: Uint8ClampedArray | undefined
    const ctx = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        data = img.data
      },
    }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
    renderFrameToCanvas(canvas, frame({ fileName: 'm.dcm', rows: 1, cols: 2, pixels: new Float32Array([0, 100]), photometric }), {
      windowCenter: 50,
      windowWidth: 100,
      invert,
    })
    return [data![0], data![4]]
  }

  it('lets the toggle flip both MONOCHROME1 and MONOCHROME2', () => {
    expect(render('MONOCHROME2', false)).toEqual([0, 255])
    expect(render('MONOCHROME2', true)).toEqual([255, 0])
    expect(render('MONOCHROME1', false)).toEqual([255, 0])
    expect(render('MONOCHROME1', true)).toEqual([0, 255])
  })
})

describe('effective SOP from the case listing (#217)', () => {
  it('uses the SOP UID the case assigned to a colliding slice', async () => {
    const bytes = syntheticDicom({ rows: 1, cols: 1, samples: [900], sopInstanceUid: '1.2.3' })
    const file = asFile(bytes, 'second.dcm')
    setEffectiveSop(file, '1.2.3.42')
    const [f] = await buildDicomFramePreviews(file)
    expect(f!.sopInstanceUid).toBe('1.2.3.42')
    const [plain] = await buildDicomFramePreviews(asFile(bytes, 'first.dcm'))
    expect(plain!.sopInstanceUid).toBe('1.2.3')
  })
})
