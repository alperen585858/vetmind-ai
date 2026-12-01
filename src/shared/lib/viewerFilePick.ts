/**
 * Which DICOM files the viewer downloads when a study has more slices than it can hold.
 * Series that carry a finding mark come first (whole series, so scrolling them works);
 * the rest of the budget is filled in upload order. Returned in upload order.
 */
import type { DicomStudyMeta } from '../types'

export type PickableFile = { filename: string }

export function pickViewerFiles(
  files: PickableFile[],
  study: DicomStudyMeta | null | undefined,
  markedSops: Iterable<string>,
  budget: number,
): number[] {
  const all = files.map((_, i) => i)
  if (files.length <= budget) return all
  const wanted = new Set(markedSops)
  if (!study || !wanted.size) return all.slice(0, budget)

  const seriesOfFile = new Map<string, string>()
  const markedSeries = new Set<string>()
  for (const s of study.series ?? []) {
    for (const inst of s.instances ?? []) {
      if (inst.filename) seriesOfFile.set(inst.filename, s.series_instance_uid)
      if (wanted.has(inst.sop_instance_uid)) markedSeries.add(s.series_instance_uid)
    }
  }
  if (!markedSeries.size) return all.slice(0, budget)

  const chosen = new Set<number>()
  for (const i of all) {
    if (chosen.size >= budget) break
    const series = seriesOfFile.get(files[i]!.filename)
    if (series && markedSeries.has(series)) chosen.add(i)
  }
  for (const i of all) {
    if (chosen.size >= budget) break
    chosen.add(i)
  }
  return [...chosen].sort((a, b) => a - b)
}

/** True when a study is larger than the viewer budget and has marks worth prioritising. */
export function needsSmartPick(study: DicomStudyMeta | null | undefined, markedSops: string[], budget: number): boolean {
  if (!study || !markedSops.length) return false
  const total = (study.series ?? []).reduce((n, s) => n + (s.instances?.length ?? 0), 0)
  return total > budget
}
