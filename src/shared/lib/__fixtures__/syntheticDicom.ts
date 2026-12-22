/**
 * Builds small synthetic Part 10 DICOM files for decoder tests (no patient data, no real images).
 * Only the tags the preview decoder reads are written.
 */

export const TS = {
  implicitLe: '1.2.840.10008.1.2',
  explicitLe: '1.2.840.10008.1.2.1',
  explicitBe: '1.2.840.10008.1.2.2',
  rle: '1.2.840.10008.1.2.5',
} as const

type Vr = 'US' | 'CS' | 'AS' | 'IS' | 'DS' | 'UI' | 'OB' | 'OW' | 'UL' | 'PN' | 'LO'

class Writer {
  bytes: number[] = []
  constructor(private littleEndian: boolean) {}
  u16(v: number) {
    const b = [v & 0xff, (v >> 8) & 0xff]
    this.bytes.push(...(this.littleEndian ? b : b.reverse()))
  }
  u32(v: number) {
    const b = [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
    this.bytes.push(...(this.littleEndian ? b : b.reverse()))
  }
  raw(b: ArrayLike<number>) {
    for (let i = 0; i < b.length; i++) this.bytes.push(b[i]!)
  }
  element(group: number, elem: number, vr: Vr, value: ArrayLike<number>, undefinedLength = false) {
    this.u16(group)
    this.u16(elem)
    this.raw([vr.charCodeAt(0), vr.charCodeAt(1)])
    if (vr === 'OB' || vr === 'OW') {
      this.u16(0)
      this.u32(undefinedLength ? 0xffffffff : value.length)
    } else {
      this.u16(value.length)
    }
    this.raw(value)
  }
  text(group: number, elem: number, vr: Vr, s: string) {
    const padded = s.length % 2 ? s + (vr === 'UI' ? '\0' : ' ') : s
    this.element(group, elem, vr, Array.from(padded, (c) => c.charCodeAt(0)))
  }
  us(group: number, elem: number, v: number) {
    const w = new Writer(this.littleEndian)
    w.u16(v)
    this.element(group, elem, 'US', w.bytes)
  }
}

/** MR Image Storage: the files are written with modality MR. */
const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4'

export interface SyntheticDicomOptions {
  transferSyntax?: string
  rows: number
  cols: number
  bitsAllocated?: number
  bitsStored?: number
  highBit?: number
  pixelRepresentation?: number
  samplesPerPixel?: number
  photometric?: string
  frames?: number
  sopInstanceUid?: string
  seriesInstanceUid?: string
  /** Written only when given (the backend needs it for a real upload). */
  studyInstanceUid?: string
  /** Geometry tags, each written only when given: values joined with a backslash. */
  imagePositionPatient?: string
  imageOrientationPatient?: string
  /** Between rows, then between columns (mm). */
  pixelSpacing?: string
  /** Patient's Name (0010,0010), ASCII only. */
  patientName?: string
  /** Patient Species Description (0010,2201), ASCII only. */
  patientSpecies?: string
  /** Further patient tags, ASCII only, each written only when given. */
  patientSex?: string
  patientAge?: string
  patientWeight?: string
  patientNeutered?: string
  patientBreed?: string
  responsiblePerson?: string
  /** Uncompressed sample values (all frames, row-major); written in the syntax's byte order. */
  samples?: number[]
  /** Raw PixelData bytes, used as-is (e.g. truncated payloads). */
  pixelBytes?: number[]
  /** Encapsulated fragments (one per frame), for compressed syntaxes. */
  fragments?: Uint8Array[]
}

export function syntheticDicom(o: SyntheticDicomOptions): Uint8Array {
  const ts = o.transferSyntax ?? TS.explicitLe
  const bitsAllocated = o.bitsAllocated ?? 16
  const le = ts !== TS.explicitBe

  const sopInstanceUid = o.sopInstanceUid ?? '1.2.3.4.5'
  // A complete file meta header, as a real modality writes it: the server's
  // de-identification refuses a file without its SOP class and instance (0002,0002/0003).
  const meta = new Writer(true)
  meta.text(0x0002, 0x0002, 'UI', MR_IMAGE_STORAGE)
  meta.text(0x0002, 0x0003, 'UI', sopInstanceUid)
  meta.text(0x0002, 0x0010, 'UI', ts)
  const head = new Writer(true)
  head.raw(new Array(128).fill(0))
  head.raw([0x44, 0x49, 0x43, 0x4d]) // DICM
  const len = new Writer(true)
  len.u32(meta.bytes.length)
  head.element(0x0002, 0x0000, 'UL', len.bytes)
  head.raw(meta.bytes)

  const ds = new Writer(le)
  ds.text(0x0008, 0x0016, 'UI', MR_IMAGE_STORAGE)
  ds.text(0x0008, 0x0018, 'UI', sopInstanceUid)
  ds.text(0x0008, 0x0060, 'CS', 'MR')
  if (o.patientName !== undefined) ds.text(0x0010, 0x0010, 'PN', o.patientName)
  if (o.patientSex !== undefined) ds.text(0x0010, 0x0040, 'CS', o.patientSex)
  if (o.patientAge !== undefined) ds.text(0x0010, 0x1010, 'AS', o.patientAge)
  if (o.patientWeight !== undefined) ds.text(0x0010, 0x1030, 'DS', o.patientWeight)
  if (o.patientSpecies !== undefined) ds.text(0x0010, 0x2201, 'LO', o.patientSpecies)
  if (o.patientNeutered !== undefined) ds.text(0x0010, 0x2203, 'CS', o.patientNeutered)
  if (o.patientBreed !== undefined) ds.text(0x0010, 0x2292, 'LO', o.patientBreed)
  if (o.responsiblePerson !== undefined) ds.text(0x0010, 0x2297, 'PN', o.responsiblePerson)
  if (o.studyInstanceUid !== undefined) ds.text(0x0020, 0x000d, 'UI', o.studyInstanceUid)
  ds.text(0x0020, 0x000e, 'UI', o.seriesInstanceUid ?? '1.2.3.4')
  if (o.imagePositionPatient !== undefined) ds.text(0x0020, 0x0032, 'DS', o.imagePositionPatient)
  if (o.imageOrientationPatient !== undefined) ds.text(0x0020, 0x0037, 'DS', o.imageOrientationPatient)
  ds.us(0x0028, 0x0002, o.samplesPerPixel ?? 1)
  ds.text(0x0028, 0x0004, 'CS', o.photometric ?? 'MONOCHROME2')
  if (o.frames && o.frames > 1) ds.text(0x0028, 0x0008, 'IS', String(o.frames))
  ds.us(0x0028, 0x0010, o.rows)
  ds.us(0x0028, 0x0011, o.cols)
  if (o.pixelSpacing !== undefined) ds.text(0x0028, 0x0030, 'DS', o.pixelSpacing)
  ds.us(0x0028, 0x0100, bitsAllocated)
  ds.us(0x0028, 0x0101, o.bitsStored ?? bitsAllocated)
  ds.us(0x0028, 0x0102, o.highBit ?? (o.bitsStored ?? bitsAllocated) - 1)
  ds.us(0x0028, 0x0103, o.pixelRepresentation ?? 0)

  if (o.fragments) {
    const px = new Writer(true)
    px.u16(0xfffe)
    px.u16(0xe000)
    px.u32(0) // empty basic offset table
    for (const f of o.fragments) {
      px.u16(0xfffe)
      px.u16(0xe000)
      px.u32(f.length)
      px.raw(f)
    }
    px.u16(0xfffe)
    px.u16(0xe0dd)
    px.u32(0)
    ds.element(0x7fe0, 0x0010, 'OB', px.bytes, true)
  } else {
    let bytes = o.pixelBytes
    if (!bytes) {
      const w = new Writer(le)
      for (const v of o.samples ?? []) {
        if (bitsAllocated === 8) w.raw([v & 0xff])
        else w.u16(v & 0xffff)
      }
      bytes = w.bytes
    }
    if (bytes.length % 2) bytes = [...bytes, 0]
    ds.element(0x7fe0, 0x0010, bitsAllocated === 8 ? 'OB' : 'OW', bytes)
  }
  return Uint8Array.from([...head.bytes, ...ds.bytes])
}

/** PackBits-encode one byte plane as literal runs (valid RLE, not compact). */
function packLiteral(plane: number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < plane.length; i += 128) {
    const chunk = plane.slice(i, i + 128)
    out.push(chunk.length - 1, ...chunk)
  }
  if (out.length % 2) out.push(0x80) // no-op padding byte
  return out
}

/** DICOM RLE frame for 16-bit unsigned single-sample pixels; first plane uses a replicate run. */
export function rleFrame16(samples: number[]): Uint8Array {
  const hi = samples.map((v) => (v >> 8) & 0xff)
  const lo = samples.map((v) => v & 0xff)
  // High byte plane as a replicate run when all equal, to exercise both PackBits forms.
  const hiSeg = hi.every((b) => b === hi[0]) && hi.length <= 128 ? [1 - hi.length, hi[0]!] : packLiteral(hi)
  const loSeg = packLiteral(lo)
  const header = new Array(64).fill(0)
  const put = (at: number, v: number) => {
    header[at] = v & 0xff
    header[at + 1] = (v >> 8) & 0xff
    header[at + 2] = (v >> 16) & 0xff
    header[at + 3] = (v >> 24) & 0xff
  }
  put(0, 2)
  put(4, 64)
  put(8, 64 + hiSeg.length)
  const frame = [...header, ...hiSeg.map((b) => b & 0xff), ...loSeg]
  if (frame.length % 2) frame.push(0)
  return Uint8Array.from(frame)
}

export function asFile(bytes: Uint8Array, name = 'synthetic.dcm'): File {
  return new File([bytes], name, { type: 'application/dicom' })
}
