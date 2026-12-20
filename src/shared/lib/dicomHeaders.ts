/**
 * Read DICOM header tags (patient, study, series) for every picked file without
 * touching pixel data. The browser viewer only decodes a budget of files; checks
 * that must see the whole selection (patient identity, series count, series tree)
 * use these headers instead.
 */
import { parseDicom } from 'dicom-parser'
import { rememberDicomSource } from './dicomSourceFile'
import { effectiveSopOf } from './effectiveSop'
import type { DicomFramePreview } from './dicomPreview'

export type DicomHeader = {
  fileName: string
  relativePath?: string
  ok: boolean
  modality?: string
  studyDescription?: string
  studyInstanceUid?: string
  seriesDescription?: string
  seriesInstanceUid?: string
  sopInstanceUid?: string
  instanceNumber?: number
  patientName?: string
  patientSpecies?: string
  /** Patient's Sex (0010,0040): M, F or O. */
  patientSex?: string
  /** Patient's Age (0010,1010), e.g. 007Y or 018M. */
  patientAge?: string
  /** Patient's Weight (0010,1030), kg. */
  patientWeight?: string
  /** Patient's Sex Neutered (0010,2203): ALTERED or UNALTERED. */
  patientNeutered?: string
  /** Patient Breed Description (0010,2292). */
  patientBreed?: string
  /** Responsible Person (0010,2297): the owner. */
  responsiblePerson?: string
  numberOfFrames?: number
  rows?: number
  cols?: number
}

/** Headers almost always end well before this; larger ones fall back to the whole file. */
export const HEADER_PROBE_BYTES = 64 * 1024
const PIXEL_DATA = 'x7fe00010'

type DataSet = ReturnType<typeof parseDicom>

const cache = new WeakMap<File, Promise<DicomHeader>>()

function str(ds: DataSet, tag: string): string | undefined {
  const v = ds.string(tag)
  return v ? v.trim() || undefined : undefined
}

function parseHeader(bytes: Uint8Array): { ds: DataSet | null; complete: boolean } {
  try {
    return { ds: parseDicom(bytes, { untilTag: PIXEL_DATA }), complete: true }
  } catch (err) {
    // dicom-parser reports what it parsed before running out of bytes.
    const partial = (err as { dataSet?: DataSet } | null)?.dataSet
    return { ds: partial ?? null, complete: false }
  }
}

function toHeader(file: File, ds: DataSet): DicomHeader {
  const frames = Number(str(ds, 'x00280008') ?? '1')
  return {
    fileName: file.name,
    relativePath: file.webkitRelativePath || undefined,
    ok: true,
    modality: str(ds, 'x00080060'),
    studyDescription: str(ds, 'x00081030'),
    studyInstanceUid: str(ds, 'x0020000d'),
    seriesDescription: str(ds, 'x0008103e'),
    seriesInstanceUid: str(ds, 'x0020000e'),
    sopInstanceUid: effectiveSopOf(file) || str(ds, 'x00080018'),
    instanceNumber: ds.intString('x00200013'),
    patientName: str(ds, 'x00100010'),
    patientSpecies: str(ds, 'x00102201'),
    patientSex: str(ds, 'x00100040'),
    patientAge: str(ds, 'x00101010'),
    patientWeight: str(ds, 'x00101030'),
    patientNeutered: str(ds, 'x00102203'),
    patientBreed: str(ds, 'x00102292'),
    responsiblePerson: str(ds, 'x00102297'),
    numberOfFrames: Number.isFinite(frames) && frames > 0 ? frames : 1,
    rows: ds.uint16('x00280010'),
    cols: ds.uint16('x00280011'),
  }
}

/** Uncached read; `probeBytes` is only lowered by tests. */
export async function readHeaderUncached(file: File, probeBytes = HEADER_PROBE_BYTES): Promise<DicomHeader> {
  const failed: DicomHeader = { fileName: file.name, relativePath: file.webkitRelativePath || undefined, ok: false }
  try {
    const probe = new Uint8Array(await file.slice(0, probeBytes).arrayBuffer())
    const first = parseHeader(probe)
    // Long header (big private tags, embedded overlays): parse the whole file, still stopping at pixels.
    const parsed = !first.complete && file.size > probeBytes ? parseHeader(new Uint8Array(await file.arrayBuffer())) : first
    return parsed.ds ? toHeader(file, parsed.ds) : failed
  } catch {
    return failed
  }
}

/** Header of one file; cached per File object so re-renders and added files cost nothing. */
export function readDicomHeader(file: File): Promise<DicomHeader> {
  let pending = cache.get(file)
  if (!pending) {
    pending = readHeaderUncached(file)
    cache.set(file, pending)
  }
  return pending
}

/** Headers for many files in order; yields to the UI and stops early when aborted. */
export async function readDicomHeaders(
  files: File[],
  opts?: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
): Promise<DicomHeader[]> {
  const out: DicomHeader[] = []
  for (let i = 0; i < files.length; i++) {
    if (opts?.signal?.aborted) break
    out.push(await readDicomHeader(files[i]!))
    opts?.onProgress?.(i + 1, files.length)
    if (i > 0 && i % 16 === 0) await new Promise((r) => setTimeout(r, 0))
  }
  return out
}

/**
 * Metadata-only stand-in for a file the viewer has not decoded, so the series tree can
 * place it in its real series. It carries no pixels and is linked to its source file.
 */
export function headerPlaceholderFrame(file: File, header: DicomHeader): DicomFramePreview {
  const frame: DicomFramePreview = {
    fileName: header.fileName,
    relativePath: header.relativePath,
    modality: header.modality,
    studyDescription: header.studyDescription,
    studyInstanceUid: header.studyInstanceUid,
    seriesDescription: header.seriesDescription,
    seriesInstanceUid: header.seriesInstanceUid,
    sopInstanceUid: header.sopInstanceUid,
    instanceNumber: header.instanceNumber,
    patientName: header.patientName,
    patientSpecies: header.patientSpecies,
    numberOfFrames: header.numberOfFrames,
    ok: false,
  }
  rememberDicomSource(frame, file)
  return frame
}

/** Series identity used by the viewer and the series tree. */
export function headerSeriesKey(h: Pick<DicomHeader, 'seriesInstanceUid' | 'seriesDescription'>): string {
  if (h.seriesInstanceUid) return h.seriesInstanceUid
  if (h.seriesDescription) return `desc:${h.seriesDescription}`
  return 'ungrouped'
}

/** Rough decoded size of a file in the viewer (Float32 pixels per frame). */
export function decodedBytesEstimate(h: Pick<DicomHeader, 'rows' | 'cols' | 'numberOfFrames'> | undefined): number {
  if (!h?.rows || !h.cols) return 0
  return h.rows * h.cols * 4 * Math.min(h.numberOfFrames ?? 1, 512)
}
