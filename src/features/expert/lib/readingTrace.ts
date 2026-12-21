import type { BackendFinding, BackendTraceBatch, BackendTraceFinding, BackendTraceFrame } from '../../../shared/types'

type FrameOutcome = BackendTraceFrame['outcome']

/** The number a radiologist sees on the slice; frames of a multi-frame file are told apart. */
export function sliceName(frame: BackendTraceFrame): string {
  const instance = frame.instance_number ?? '?'
  return frame.frame_index > 0 ? `${instance}/${frame.frame_index + 1}` : String(instance)
}

export interface SliceGroup {
  key: string
  series: string | null
  outcome: FrameOutcome
  slices: string[]
}

/** The slices of a batch by series and by what happened to them, in the order they were planned. */
export function sliceGroups(batch: BackendTraceBatch): SliceGroup[] {
  const groups = new Map<string, SliceGroup>()
  for (const frame of batch.frames) {
    const key = `${frame.series_instance_uid ?? ''}|${frame.series_label ?? ''}|${frame.outcome}`
    const group = groups.get(key) ?? { key, series: frame.series_label ?? null, outcome: frame.outcome, slices: [] }
    group.slices.push(sliceName(frame))
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** The slice a finding was read on; null when the model named none that was sent. */
export function findingFrame(batch: BackendTraceBatch, finding: BackendTraceFinding): BackendTraceFrame | null {
  if (finding.image == null) return null
  return batch.frames.find((frame) => frame.image === finding.image) ?? null
}

/** The words of this batch, or those of the finding it ended up in. */
export function findingText(finding: BackendTraceFinding, output: BackendFinding[]): string {
  const kept = finding.output_index == null ? undefined : output[finding.output_index]
  return finding.description ?? kept?.description ?? finding.finding_code
}

export function frameTotals(batches: BackendTraceBatch[]): { sent: number; planned: number } {
  const frames = batches.flatMap((batch) => batch.frames)
  return { sent: frames.filter((frame) => frame.outcome === 'sent').length, planned: frames.length }
}
