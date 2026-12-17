import { rememberDicomSource } from './dicomSourceFile'
/**
 * Client-side DICOM decode for radiologist viewing.
 * Keeps float pixels so window/level can be adjusted live.
 * NOT pixel-based AI diagnosis. Not clinical/PACS-grade validation.
 */

import {
  parseDicom,
  readEncapsulatedImageFrame,
  readEncapsulatedPixelDataFromFragments,
} from 'dicom-parser'
import { effectiveSopOf } from './effectiveSop'

export interface DicomFramePreview {
  fileName: string
  relativePath?: string
  ok: boolean
  error?: string
  modality?: string
  rows?: number
  cols?: number
  studyDescription?: string
  seriesDescription?: string
  seriesInstanceUid?: string
  studyInstanceUid?: string
  sopInstanceUid?: string
  instanceNumber?: number
  photometric?: string
  /** Rescale slope/intercept applied float pixels (rows*cols). */
  pixels?: Float32Array
  pixelMin?: number
  pixelMax?: number
  /** Default window from DICOM tags when present. */
  defaultWindowCenter?: number
  defaultWindowWidth?: number
  /** Row/col spacing in mm when PixelSpacing present (calibrated measure). */
  pixelSpacingMm?: [number, number]
  /** Image Position Patient (x,y,z) when present — used for spatial slice sort. */
  imagePositionPatient?: [number, number, number]
  /** Slice Location tag when present (fallback axis). */
  sliceLocation?: number
  /** Cached thumbnail data URL (auto window). */
  thumbUrl?: string
  /** Transfer syntax UID when readable (unsupported syntax → ok:false). */
  transferSyntaxUid?: string
  /** Frame number inside a multi-frame file (absent for single-frame files). */
  frameIndex?: number
  /** NumberOfFrames of the source file. */
  numberOfFrames?: number
  /** Patient's Name (0010,0010); vet convention is `Owner^Animal`. Used only for the mismatch hint. */
  patientName?: string
  /** Patient Species Description (0010,2201), e.g. "Canine". */
  patientSpecies?: string
}

function tag(ds: ReturnType<typeof parseDicom>, name: string): string | undefined {
  return ds.string(name)?.trim() || undefined
}

function firstNumber(ds: ReturnType<typeof parseDicom>, name: string): number | undefined {
  const raw = ds.string(name)
  if (!raw) return undefined
  const first = raw.split('\\')[0]
  const n = Number(first)
  return Number.isFinite(n) ? n : undefined
}

function parseFloatTriplet(raw: string | undefined): [number, number, number] | undefined {
  if (!raw) return undefined
  const parts = raw.split('\\').map((p) => Number(p.trim()))
  if (parts.length < 3) return undefined
  if (!parts.slice(0, 3).every((n) => Number.isFinite(n))) return undefined
  return [parts[0]!, parts[1]!, parts[2]!]
}

/** Spatial / instance sort key — never invents positions; falls back to InstanceNumber then filename. */
export function frameSortKey(f: DicomFramePreview): [number, number, number, number, string] {
  if (f.imagePositionPatient) {
    const [x, y, z] = f.imagePositionPatient
    return [0, z, y, x, f.sopInstanceUid || f.fileName]
  }
  if (f.sliceLocation != null && Number.isFinite(f.sliceLocation)) {
    return [1, f.sliceLocation, 0, 0, f.sopInstanceUid || f.fileName]
  }
  if (f.instanceNumber != null) {
    return [2, f.instanceNumber, 0, 0, f.sopInstanceUid || f.fileName]
  }
  return [3, 0, 0, 0, f.fileName]
}

export function sortFramesSpatially(frames: DicomFramePreview[]): DicomFramePreview[] {
  return [...frames].sort((a, b) => {
    const ka = frameSortKey(a)
    const kb = frameSortKey(b)
    for (let i = 0; i < 4; i++) {
      if (ka[i] !== kb[i]) return (ka[i] as number) - (kb[i] as number)
    }
    const byId = String(ka[4]).localeCompare(String(kb[4]))
    return byId || (a.frameIndex ?? 0) - (b.frameIndex ?? 0)
  })
}

export function seriesKeyOf(f: DicomFramePreview): string {
  return f.seriesInstanceUid || (f.seriesDescription ? `desc:${f.seriesDescription}` : 'ungrouped')
}

export function groupFramesBySeries(frames: DicomFramePreview[]): {
  key: string
  label: string
  modality?: string
  frames: DicomFramePreview[]
  thumbUrl?: string
}[] {
  const map = new Map<string, DicomFramePreview[]>()
  for (const f of frames) {
    const key = seriesKeyOf(f)
    const list = map.get(key) || []
    list.push(f)
    map.set(key, list)
  }
  return [...map.entries()].map(([key, list]) => {
    const sorted = sortFramesSpatially(list)
    const first = sorted.find((x) => x.ok) || sorted[0]
    return {
      key,
      label: first?.seriesDescription || key.slice(0, 12),
      modality: first?.modality,
      frames: sorted,
      thumbUrl: first?.thumbUrl,
    }
  })
}

/** One ImageData per 2d context, reused while the frame size stays the same (window drags repaint often). */
const imageCache = new WeakMap<object, ImageData>()

export function renderFrameToCanvas(
  canvas: HTMLCanvasElement,
  frame: DicomFramePreview,
  opts: { windowCenter: number; windowWidth: number; invert?: boolean },
): void {
  if (!frame.ok || !frame.pixels || !frame.rows || !frame.cols) return
  const { rows, cols, pixels, photometric } = frame
  // Assigning width/height clears and reallocates the canvas; skip it when nothing changed.
  if (canvas.width !== cols) canvas.width = cols
  if (canvas.height !== rows) canvas.height = rows
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const ww = Math.max(1, opts.windowWidth)
  const wc = opts.windowCenter
  const lo = wc - ww / 2
  const range = wc + ww / 2 - lo
  // MONOCHROME1 is inverted by default; the user toggle flips whatever the default is.
  const invert = Boolean(opts.invert) !== (photometric === 'MONOCHROME1')
  let image = imageCache.get(ctx)
  if (!image || image.width !== cols || image.height !== rows) {
    image = ctx.createImageData(cols, rows)
    for (let o = 3; o < image.data.length; o += 4) image.data[o] = 255
    imageCache.set(ctx, image)
  }
  const data = image.data

  for (let i = 0, o = 0; i < pixels.length; i++, o += 4) {
    let g = ((pixels[i]! - lo) / range) * 255
    g = g < 0 ? 0 : g > 255 ? 255 : g
    if (invert) g = 255 - g
    // The clamped array rounds once; the other channels copy the rounded value.
    data[o] = g
    data[o + 1] = data[o]!
    data[o + 2] = data[o]!
  }
  ctx.putImageData(image, 0, 0)
}

/** ROI mean/min/max over pixel values (display units after rescale). Bounds clamped to image. */
export function roiStats(
  frame: DicomFramePreview,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { mean: number; min: number; max: number; count: number } | null {
  if (!frame.ok || !frame.pixels || !frame.rows || !frame.cols) return null
  const left = Math.max(0, Math.min(Math.floor(x0), Math.floor(x1)))
  const right = Math.min(frame.cols - 1, Math.max(Math.floor(x0), Math.floor(x1)))
  const top = Math.max(0, Math.min(Math.floor(y0), Math.floor(y1)))
  const bottom = Math.min(frame.rows - 1, Math.max(Math.floor(y0), Math.floor(y1)))
  if (right < left || bottom < top) return null
  let sum = 0
  let min = Infinity
  let max = -Infinity
  let count = 0
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const v = frame.pixels[y * frame.cols + x]!
      sum += v
      if (v < min) min = v
      if (v > max) max = v
      count++
    }
  }
  if (!count) return null
  return { mean: sum / count, min, max, count }
}

export function autoWindow(frame: DicomFramePreview): { center: number; width: number } {
  if (frame.defaultWindowCenter != null && frame.defaultWindowWidth != null && frame.defaultWindowWidth > 0) {
    return { center: frame.defaultWindowCenter, width: frame.defaultWindowWidth }
  }
  const min = frame.pixelMin ?? 0
  const max = frame.pixelMax ?? 1
  const width = Math.max(1, max - min)
  return { center: min + width / 2, width }
}

/** Rec. 601 luma — RGB CR / SendToPACS secondary capture → grayscale preview. */
function rgbToLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

const EXPLICIT_BE = '1.2.840.10008.1.2.2'
const DEFLATED_LE = '1.2.840.10008.1.2.1.99'
const RLE_LOSSLESS = '1.2.840.10008.1.2.5'
/** JPEG Lossless (Process 14 and its SV1 variant), common in veterinary MR exports. */
const JPEG_LOSSLESS_SYNTAXES = new Set(['1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70'])

/** Frame count from NumberOfFrames; 1 when absent or unreadable. */
export function numberOfFrames(dataSet: ReturnType<typeof parseDicom>): number {
  const n = dataSet.intString('x00280008')
  return n != null && Number.isFinite(n) && n > 1 ? Math.floor(n) : 1
}

/** Compressed bytes of one frame of encapsulated PixelData. */
function encapsulatedFrame(
  dataSet: ReturnType<typeof parseDicom>,
  frameIndex: number,
  frames: number,
): Uint8Array {
  const el = dataSet.elements.x7fe00010!
  const fragments = el.fragments ?? []
  if (el.basicOffsetTable?.length) return readEncapsulatedImageFrame(dataSet, el, frameIndex)
  if (frames === 1) return readEncapsulatedPixelDataFromFragments(dataSet, el, 0, fragments.length)
  if (fragments.length === frames) return readEncapsulatedPixelDataFromFragments(dataSet, el, frameIndex, 1)
  throw new Error('Çok kareli sıkıştırılmış PixelData kare tablosu olmadan okunamıyor')
}

/**
 * Decompress the first frame of encapsulated JPEG Lossless PixelData to raw little-endian
 * samples. Returns undefined when the file is not JPEG Lossless (caller keeps the raw path).
 * The decoder is loaded on demand so uncompressed studies do not pay for it.
 */
export async function decodeJpegLosslessFrame(
  dataSet: ReturnType<typeof parseDicom>,
  frameIndex = 0,
): Promise<Uint8Array | undefined> {
  const transferSyntax = tag(dataSet, 'x00020010') || ''
  const pixelElement = dataSet.elements.x7fe00010
  if (!JPEG_LOSSLESS_SYNTAXES.has(transferSyntax) || !pixelElement?.fragments?.length) {
    return undefined
  }
  const frame = encapsulatedFrame(dataSet, frameIndex, numberOfFrames(dataSet))
  const { Decoder } = await import('jpeg-lossless-decoder-js')
  const copy = frame.slice() // own buffer: decoder reads from offset 0
  return new Uint8Array(new Decoder().decompress(copy.buffer, 0, copy.byteLength))
}

/**
 * DICOM RLE Lossless (PS3.5 Annex G) for one frame → interleaved little-endian samples.
 * Segments hold byte planes: per sample, most significant byte first.
 */
export function decodeRleFrame(
  frame: Uint8Array,
  rows: number,
  cols: number,
  samplesPerPixel: number,
  bitsAllocated: number,
): Uint8Array {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  if (frame.byteLength < 64) throw new Error('RLE başlığı eksik')
  const segments = view.getUint32(0, true)
  const bytesPerSample = bitsAllocated / 8
  if (!Number.isInteger(bytesPerSample) || segments !== samplesPerPixel * bytesPerSample) {
    throw new Error(`RLE segment sayısı (${segments}) görüntü yapısıyla uyuşmuyor`)
  }
  const count = rows * cols
  const out = new Uint8Array(count * samplesPerPixel * bytesPerSample)
  for (let s = 0; s < segments; s++) {
    const start = view.getUint32(4 + s * 4, true)
    const end = s + 1 < segments ? view.getUint32(8 + s * 4, true) : frame.byteLength
    const sample = Math.floor(s / bytesPerSample)
    const byteInSample = bytesPerSample - 1 - (s % bytesPerSample) // MSB segment → high byte
    let p = 0
    let i = start
    while (p < count && i < end) {
      const n = (frame[i++]! << 24) >> 24 // signed header byte
      if (n >= 0) {
        for (let k = 0; k <= n && p < count && i < end; k++, p++) {
          out[(p * samplesPerPixel + sample) * bytesPerSample + byteInSample] = frame[i++]!
        }
      } else if (n !== -128) {
        const v = frame[i++]!
        for (let k = 0; k < 1 - n && p < count; k++, p++) {
          out[(p * samplesPerPixel + sample) * bytesPerSample + byteInSample] = v
        }
      }
    }
    if (p < count) throw new Error('RLE segmenti beklenenden kısa (eksik PixelData)')
  }
  return out
}

interface PixelLayout {
  bitsAllocated: number
  bitsStored: number
  highBit: number
  signed: boolean
  samplesPerPixel: number
  planarConfig: number
  slope: number
  intercept: number
  littleEndian: boolean
}

function readLayout(dataSet: ReturnType<typeof parseDicom>): PixelLayout {
  const bitsAllocated = dataSet.uint16('x00280100') ?? 16
  const bitsStored = dataSet.uint16('x00280101') ?? bitsAllocated
  return {
    bitsAllocated,
    bitsStored,
    highBit: dataSet.uint16('x00280102') ?? bitsStored - 1,
    signed: (dataSet.uint16('x00280103') ?? 0) === 1,
    samplesPerPixel: dataSet.uint16('x00280002') ?? 1,
    planarConfig: dataSet.uint16('x00280006') ?? 0,
    slope: dataSet.floatString('x00281053') ?? 1,
    intercept: dataSet.floatString('x00281052') ?? 0,
    littleEndian: (tag(dataSet, 'x00020010') || '') !== EXPLICIT_BE,
  }
}

/** Stored-bit value of a raw sample: drop bits outside BitsStored/HighBit, then sign-extend. */
export function storedValue(raw: number, bitsStored: number, highBit: number, signed: boolean): number {
  const shift = Math.max(0, highBit + 1 - bitsStored)
  const mask = bitsStored >= 32 ? 0xffffffff : 2 ** bitsStored - 1
  let v = Math.floor(raw / 2 ** shift) % (mask + 1)
  if (signed && v >= 2 ** (bitsStored - 1)) v -= 2 ** bitsStored
  return v
}

/**
 * One frame of samples → rescaled float pixels. `bytes` starts at the frame; throws when it
 * holds fewer bytes than Rows × Columns × Samples needs (truncated files are not padded with 0).
 */
function decodeFrameSamples(
  bytes: Uint8Array,
  layout: PixelLayout,
  rows: number,
  cols: number,
): Float32Array {
  const { bitsAllocated, samplesPerPixel, slope, intercept } = layout
  const count = rows * cols
  const out = new Float32Array(count)

  // Color CR / SendToPACS DEMO often ships SamplesPerPixel=3 (RGB), 8-bit.
  if (samplesPerPixel === 3) {
    if (bitsAllocated !== 8) {
      throw new Error(`RGB BitsAllocated=${bitsAllocated} desteklenmiyor (yalnız 8-bit)`)
    }
    if (bytes.length < count * 3) throw new Error('RGB PixelData eksik veya kısa')
    for (let i = 0; i < count; i++) {
      const [r, g, b] =
        layout.planarConfig === 1
          ? [bytes[i]!, bytes[count + i]!, bytes[count * 2 + i]!] // RRR… GGG… BBB…
          : [bytes[i * 3]!, bytes[i * 3 + 1]!, bytes[i * 3 + 2]!] // RGBRGB…
      out[i] = rgbToLuma(r, g, b) * slope + intercept
    }
    return out
  }

  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new Error(`BitsAllocated=${bitsAllocated} desteklenmiyor`)
  }
  const bytesPerSample = bitsAllocated / 8
  if (bytes.length < count * bytesPerSample) {
    throw new Error(
      `PixelData eksik: ${count * bytesPerSample} bayt gerekirken ${bytes.length} bayt var (dosya kesilmiş olabilir)`,
    )
  }
  const bitsStored = Math.min(layout.bitsStored, bitsAllocated)
  const highBit = Math.min(layout.highBit, bitsAllocated - 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < count; i++) {
    const raw = bytesPerSample === 1 ? bytes[i]! : view.getUint16(i * 2, layout.littleEndian)
    out[i] = storedValue(raw, bitsStored, highBit, layout.signed) * slope + intercept
  }
  return out
}

/** Bytes one uncompressed frame occupies. */
function frameByteLength(layout: PixelLayout, rows: number, cols: number): number {
  return rows * cols * layout.samplesPerPixel * (layout.bitsAllocated / 8)
}

/** Decode frame `frameIndex` of the file to rescaled float pixels (any supported syntax). */
async function decodeFramePixels(
  byteArray: Uint8Array,
  dataSet: ReturnType<typeof parseDicom>,
  rows: number,
  cols: number,
  frameIndex: number,
  frames: number,
): Promise<Float32Array> {
  const pixelElement = dataSet.elements.x7fe00010
  if (!pixelElement) throw new Error('PixelData etiketi yok')
  const layout = readLayout(dataSet)
  if (layout.samplesPerPixel !== 1 && layout.samplesPerPixel !== 3) {
    throw new Error(`Çok kanallı görüntü desteklenmiyor (samples=${layout.samplesPerPixel})`)
  }
  const transferSyntax = tag(dataSet, 'x00020010') || ''
  const encapsulated = Boolean(pixelElement.fragments?.length)

  if (encapsulated) {
    // Decoders hand back interleaved little-endian samples.
    const decodedLayout = { ...layout, littleEndian: true, planarConfig: 0 }
    if (JPEG_LOSSLESS_SYNTAXES.has(transferSyntax)) {
      const decoded = await decodeJpegLosslessFrame(dataSet, frameIndex)
      return decodeFrameSamples(decoded!, decodedLayout, rows, cols)
    }
    if (transferSyntax === RLE_LOSSLESS) {
      const rle = encapsulatedFrame(dataSet, frameIndex, frames)
      const decoded = decodeRleFrame(rle, rows, cols, layout.samplesPerPixel, layout.bitsAllocated)
      return decodeFrameSamples(decoded, decodedLayout, rows, cols)
    }
    throw new Error(`Desteklenmeyen transfer syntax (sıkıştırılmış): ${transferSyntax}`)
  }
  if (transferSyntax === DEFLATED_LE) {
    throw new Error(`Desteklenmeyen transfer syntax (deflate): ${transferSyntax}`)
  }

  const frameBytes = frameByteLength(layout, rows, cols)
  const start = pixelElement.dataOffset + frameIndex * frameBytes
  // Declared length may exceed what the file holds; never read past either.
  const end = Math.min(pixelElement.dataOffset + pixelElement.length, byteArray.length)
  const available = Math.max(0, Math.min(frameBytes, end - start))
  return decodeFrameSamples(byteArray.subarray(start, start + available), layout, rows, cols)
}

function makeThumb(frame: DicomFramePreview): string | undefined {
  if (!frame.pixels || !frame.rows || !frame.cols || typeof document === 'undefined') return undefined
  const canvas = document.createElement('canvas')
  const { center, width } = autoWindow(frame)
  renderFrameToCanvas(canvas, frame, { windowCenter: center, windowWidth: width })
  const thumb = document.createElement('canvas')
  const tw = 64
  const th = Math.max(1, Math.round((frame.rows / frame.cols) * tw))
  thumb.width = tw
  thumb.height = th
  const tctx = thumb.getContext('2d')
  if (!tctx) return canvas.toDataURL('image/png')
  tctx.drawImage(canvas, 0, 0, tw, th)
  return thumb.toDataURL('image/jpeg', 0.7)
}

/** Upper bound on frames decoded from one multi-frame file (cine loops can hold hundreds). */
export const MAX_FRAMES_PER_FILE = 512

/**
 * Decode every frame of one DICOM file (NumberOfFrames, capped). Single-frame files give one
 * preview; frames of a multi-frame file share the SOP UID and carry their own `frameIndex`.
 */
export async function buildDicomFramePreviews(
  file: File,
  opts?: { sopOverride?: string },
): Promise<DicomFramePreview[]> {
  const frames = await decodeDicomFramePreviews(file, opts)
  // Include metadata-only and failed previews: they still represent this exact file.
  for (const frame of frames) rememberDicomSource(frame, file)
  return frames
}

async function decodeDicomFramePreviews(
  file: File,
  opts?: { sopOverride?: string },
): Promise<DicomFramePreview[]> {
  const fail = (error: string, extra?: Partial<DicomFramePreview>): DicomFramePreview[] => [
    {
      fileName: file.name,
      relativePath: file.webkitRelativePath || undefined,
      ...extra,
      ok: false,
      error,
    },
  ]
  try {
    const buf = await file.arrayBuffer()
    const byteArray = new Uint8Array(buf)
    const dataSet = parseDicom(byteArray)
    const transferSyntaxUid = tag(dataSet, 'x00020010')
    const rows = dataSet.uint16('x00280010')
    const cols = dataSet.uint16('x00280011')
    const frames = numberOfFrames(dataSet)
    const metaBase = {
      fileName: file.name,
      relativePath: file.webkitRelativePath || undefined,
      modality: tag(dataSet, 'x00080060'),
      studyDescription: tag(dataSet, 'x00081030'),
      seriesDescription: tag(dataSet, 'x0008103e'),
      seriesInstanceUid: tag(dataSet, 'x0020000e'),
      studyInstanceUid: tag(dataSet, 'x0020000d'),
      sopInstanceUid: opts?.sopOverride || effectiveSopOf(file) || tag(dataSet, 'x00080018'),
      instanceNumber: dataSet.intString('x00200013'),
      transferSyntaxUid,
      imagePositionPatient: parseFloatTriplet(tag(dataSet, 'x00200032')),
      sliceLocation: firstNumber(dataSet, 'x00201041'),
      numberOfFrames: frames,
      patientName: tag(dataSet, 'x00100010'),
      patientSpecies: tag(dataSet, 'x00102201'),
    }
    if (!rows || !cols) {
      return fail('Rows/Columns okunamadı (metadata-only dosya olabilir).', metaBase)
    }

    const photometric = (tag(dataSet, 'x00280004') || 'MONOCHROME2').toUpperCase()
    const spacingRaw = tag(dataSet, 'x00280030')
    let pixelSpacingMm: [number, number] | undefined
    if (spacingRaw) {
      const parts = spacingRaw.split('\\').map((p) => Number(p))
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0]! > 0 && parts[1]! > 0) {
        pixelSpacingMm = [parts[0]!, parts[1]!]
      }
    }

    const out: DicomFramePreview[] = []
    for (let fi = 0; fi < Math.min(frames, MAX_FRAMES_PER_FILE); fi++) {
      const frameMeta = { ...metaBase, ...(frames > 1 ? { frameIndex: fi } : {}) }
      let pixels: Float32Array
      try {
        pixels = await decodeFramePixels(byteArray, dataSet, rows, cols, fi, frames)
      } catch (err) {
        out.push({
          ...frameMeta,
          ok: false,
          rows,
          cols,
          error: err instanceof Error ? err.message : 'Piksel decode başarısız',
        })
        // A truncated or unreadable frame means the rest of the file is no better.
        break
      }
      let pixelMin = Infinity
      let pixelMax = -Infinity
      for (let i = 0; i < pixels.length; i++) {
        const v = pixels[i]!
        if (v < pixelMin) pixelMin = v
        if (v > pixelMax) pixelMax = v
      }
      if (!Number.isFinite(pixelMin) || !Number.isFinite(pixelMax)) {
        pixelMin = 0
        pixelMax = 1
      }
      const frame: DicomFramePreview = {
        ...frameMeta,
        ok: true,
        rows,
        cols,
        photometric,
        pixels,
        pixelMin,
        pixelMax,
        defaultWindowCenter: firstNumber(dataSet, 'x00281050'),
        defaultWindowWidth: firstNumber(dataSet, 'x00281051'),
        pixelSpacingMm,
      }
      frame.thumbUrl = makeThumb(frame)
      out.push(frame)
    }
    return out
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'DICOM parse başarısız')
  }
}

/** First frame of a file (single-image callers). */
export async function buildDicomPreview(file: File): Promise<DicomFramePreview> {
  return (await buildDicomFramePreviews(file))[0]!
}

/** Decode files with spatial sort. Yields periodically for large studies (lazy-friendly). */
export async function buildDicomPreviews(
  files: File[],
  opts?: {
    onProgress?: (done: number, total: number) => void
    /** Called after each file with all frames decoded so far (spatially sorted, new array each time). */
    onFrames?: (frames: DicomFramePreview[]) => void
    /** Minimum time between `onFrames` calls (sorting every file is wasted work for large studies). */
    framesIntervalMs?: number
    signal?: AbortSignal
    /** Effective SOP UID per file index (server-repaired duplicates), keyed like `files`. */
    sopOverrides?: (string | undefined)[]
  },
): Promise<DicomFramePreview[]> {
  const out: DicomFramePreview[] = []
  let lastEmit = 0
  for (let i = 0; i < files.length; i++) {
    if (opts?.signal?.aborted) break
    out.push(...(await buildDicomFramePreviews(files[i]!, { sopOverride: opts?.sopOverrides?.[i] })))
    opts?.onProgress?.(i + 1, files.length)
    if (opts?.onFrames && !opts.signal?.aborted && i < files.length - 1) {
      const now = Date.now()
      if (now - lastEmit >= (opts.framesIntervalMs ?? 0)) {
        lastEmit = now
        opts.onFrames(sortFramesSpatially(out))
      }
    }
    // Yield to UI every few frames for large studies
    if (i > 0 && i % 4 === 0) {
      await new Promise((r) => setTimeout(r, 0))
    }
  }
  return sortFramesSpatially(out)
}

/** Stable identity of a viewer frame: SOP UID plus frame number for multi-frame files. */
export function frameKey(f: Pick<DicomFramePreview, 'sopInstanceUid' | 'frameIndex' | 'fileName'>): string {
  return `${f.sopInstanceUid || f.fileName}#${f.frameIndex ?? 0}`
}

/** Client-side AI package summary (mirrors backend ImagingModelInput fields). */
export function buildClientImagingHints(frames: DicomFramePreview[]) {
  const ok = frames.filter((f) => f.ok)
  const series = new Map<string, number>()
  for (const f of ok) {
    const key = f.seriesInstanceUid || f.seriesDescription || 'unknown'
    series.set(key, (series.get(key) ?? 0) + 1)
  }
  return {
    frame_count: ok.length,
    series_count: series.size,
    modality: ok[0]?.modality ?? null,
    note: 'Display decode only. Backend ImagingModelInput is the AI contract.',
  }
}
