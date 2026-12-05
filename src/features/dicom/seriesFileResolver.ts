import type { DicomFramePreview } from '../../shared/lib/dicomPreview'
import { displayPath } from '../../shared/lib/dicomFolder'
import { dicomSourceFileOf } from '../../shared/lib/dicomSourceFile'

type Instance = { filename?: string | null; sop_instance_uid?: string | null }

/** Returns a file only if the evidence identifies one current selection, never first/last wins. */
export function createSeriesFileResolver(files: File[], frames: DicomFramePreview[]) {
  const current = new Set(files)
  const byPath = new Map<string, Set<File>>()
  const byName = new Map<string, Set<File>>()
  function add(index: Map<string, Set<File>>, key: string, file: File) {
    const group = index.get(key) ?? new Set<File>()
    group.add(file)
    index.set(key, group)
  }
  for (const file of files) {
    add(byPath, displayPath(file), file)
    add(byName, file.name, file)
  }
  function unique(group: Set<File> | undefined): File | undefined {
    return group?.size === 1 ? group.values().next().value : undefined
  }
  function fromName(path: string | undefined | null): File | undefined {
    if (!path) return undefined
    // A bare name remains ambiguous even when one candidate has no directory prefix.
    if (!path.includes('/') && !path.includes('\\')) return unique(byName.get(path))
    return unique(byPath.get(path))
  }
  function forFrame(frame: DicomFramePreview): File | undefined {
    const source = dicomSourceFileOf(frame)
    if (source) return current.has(source) ? source : undefined
    // Persisted/legacy frame metadata can lack the in-memory source reference.
    if (frame.relativePath) return fromName(frame.relativePath)
    return fromName(frame.fileName)
  }
  const bySop = new Map<string, Set<File>>()
  const bySeriesSop = new Map<string, Map<string, Set<File>>>()
  const knownByFile = new Map<File, Map<string, DicomFramePreview>>()
  for (const frame of frames) {
    const source = forFrame(frame)
    if (!source) continue
    const known = knownByFile.get(source) ?? new Map<string, DicomFramePreview>()
    // Multiframe slices share identity; retain one tag tuple instead of scanning every
    // slice again for every metadata row in a large study.
    known.set(JSON.stringify([frame.seriesInstanceUid, frame.sopInstanceUid]), frame)
    knownByFile.set(source, known)
    if (!frame.sopInstanceUid) continue
    add(bySop, frame.sopInstanceUid, source)
    if (frame.seriesInstanceUid) {
      const series = bySeriesSop.get(frame.seriesInstanceUid) ?? new Map<string, Set<File>>()
      add(series, frame.sopInstanceUid, source)
      bySeriesSop.set(frame.seriesInstanceUid, series)
    }
  }
  function forInstance(instance: Instance, seriesUid?: string | null): File | undefined {
    const candidates = instance.sop_instance_uid
      ? (seriesUid ? bySeriesSop.get(seriesUid)?.get(instance.sop_instance_uid) : bySop.get(instance.sop_instance_uid))
      : undefined
    if (candidates?.size) return unique(candidates)
    const fallback = fromName(instance.filename)
    if (!fallback) return undefined
    // Do not use a same-name replacement when decoded tags contradict old metadata.
    const known = knownByFile.get(fallback)
    if (known && [...known.values()].some((frame) =>
      (instance.sop_instance_uid && frame.sopInstanceUid && frame.sopInstanceUid !== instance.sop_instance_uid) ||
      (seriesUid && frame.seriesInstanceUid && frame.seriesInstanceUid !== seriesUid),
    )) return undefined
    return fallback
  }
  return { forFrame, forInstance }
}
