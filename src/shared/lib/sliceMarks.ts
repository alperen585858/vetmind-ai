/** Which slices carry a finding mark, for the slice bar next to the viewer. */
import type { BackendFindings } from '../types'

export type SliceMarkTone = 'ai' | 'done' | 'vet'

export type SliceMark = {
  sop: string
  /** "F2" — the finding number the report and the findings list use. */
  label: string
  tone: SliceMarkTone
  evidenceId: string
}

/**
 * One mark per finding mark that sits on a slice. Rejected marks are left out;
 * a radiologist's own mark is "vet", an accepted AI mark is "done", the rest wait ("ai").
 */
export function buildSliceMarks(findings: BackendFindings | null | undefined): SliceMark[] {
  const out: SliceMark[] = []
  ;(findings?.findings ?? []).forEach((f, i) => {
    for (const ev of f.evidence_references ?? []) {
      if (!ev.sop_instance_uid || ev.review_status === 'rejected') continue
      const tone: SliceMarkTone =
        ev.origin === 'vet_manual' ? 'vet' : ev.review_status === 'accepted' || ev.review_status === 'edited' ? 'done' : 'ai'
      out.push({ sop: ev.sop_instance_uid, label: `F${i + 1}`, tone, evidenceId: ev.evidence_id })
    }
  })
  return out
}

/** Index of the next (dir 1) or previous (dir -1) marked slice, wrapping around; null if none. */
export function nextMarkedIndex(sops: (string | undefined)[], current: number, marked: Set<string>, dir: 1 | -1): number | null {
  const n = sops.length
  for (let step = 1; step <= n; step++) {
    const i = (((current + dir * step) % n) + n) % n
    const sop = sops[i]
    if (sop && marked.has(sop)) return i
  }
  return null
}
