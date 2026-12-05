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
  function forInstance(instance: Instance, seriesUid?: string | null): File | undefined {
    const matches = instance.sop_instance_uid ? frames.filter((frame) =>
      frame.sopInstanceUid === instance.sop_instance_uid &&
      (!seriesUid || frame.seriesInstanceUid === seriesUid),
    ) : []
    const candidates = new Set(matches.map(forFrame).filter((f): f is File => Boolean(f)))
    if (candidates.size > 0) return unique(candidates)
    const fallback = fromName(instance.filename)
    if (!fallback) return undefined
    // Do not use a same-name replacement when decoded tags contradict old metadata.
    const known = frames.filter((frame) => forFrame(frame) === fallback)
    if (known.some((frame) =>
      (instance.sop_instance_uid && frame.sopInstanceUid && frame.sopInstanceUid !== instance.sop_instance_uid) ||
      (seriesUid && frame.seriesInstanceUid && frame.seriesInstanceUid !== seriesUid),
    )) return undefined
    return fallback
  }
  return { forFrame, forInstance }
}
