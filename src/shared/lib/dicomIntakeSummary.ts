/**
 * Plain-language summary of one DICOM file selection: what was added, what was skipped and why.
 * Pure helpers so the intake card stays a thin view.
 */
import type { FileRejectReason, RejectedFile } from './dicomFolder'

export type SkippedGroup = {
  reason: FileRejectReason
  count: number
  /** Individual file names (grouped placeholder entries carry no names). */
  names: string[]
}

export type SelectionSummary = {
  added: number
  skipped: number
  groups: SkippedGroup[]
}

/** Order groups so the reason the vet can act on comes first. */
const REASON_ORDER: FileRejectReason[] = [
  'not_dicom',
  'oversized_file',
  'oversized_total',
  'too_many',
  'empty',
  'duplicate',
]

export function summarizeSelection(added: number, rejected: RejectedFile[]): SelectionSummary {
  const byReason = new Map<FileRejectReason, SkippedGroup>()
  for (const r of rejected) {
    const group = byReason.get(r.reason) ?? { reason: r.reason, count: 0, names: [] }
    // A grouped entry that lists its files counts only those: hidden system files are not news.
    group.count += r.names ? r.names.length : (r.count ?? 1)
    if (r.names) group.names.push(...r.names)
    else if (r.count === undefined) group.names.push(r.name)
    byReason.set(r.reason, group)
  }
  const groups = [...byReason.values()].filter((g) => g.count > 0).sort(
    (a, b) => REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason),
  )
  return { added, skipped: groups.reduce((n, g) => n + g.count, 0), groups }
}

/** Distinct series in the loaded frames (falls back to description when the UID is missing). */
export function countSeries(frames: { seriesInstanceUid?: string; seriesDescription?: string }[]): number {
  const keys = new Set<string>()
  for (const f of frames) {
    const key = f.seriesInstanceUid || (f.seriesDescription ? `desc:${f.seriesDescription}` : '')
    if (key) keys.add(key)
  }
  return keys.size
}
