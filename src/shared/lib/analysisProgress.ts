/** Display progress for the Processing page: backend checkpoint % + time-based ETA. */

const MAX_BEFORE_FIRST_CHECKPOINT = 25

export function estimateAnalysisDurationMs(instanceCount: number | null | undefined): number {
  const n = Math.max(1, instanceCount ?? 1)
  const batches = Math.max(1, Math.ceil(n / 8))
  // prep + VLM batches + LLM draft/repair (observed ~25s for 33 frames VLM + ~45–60s report)
  return 12_000 + batches * 7_000 + 50_000
}

/**
 * Smooth bar that never goes backwards, tracks real job %, and fills toward ETA.
 * Caps at 97% until the job is terminal so we don't claim 100% early.
 */
export function displayAnalysisProgress(input: {
  backendPct: number | null | undefined
  startedAtMs: number | null | undefined
  estimatedMs: number | null | undefined
  instanceCount?: number | null
  status: string | undefined
  nowMs?: number
}): number {
  const status = input.status
  if (status === 'completed') return 100
  if (status === 'failed' || status === 'cancelled' || status === 'timed_out') {
    return Math.max(0, Math.min(100, input.backendPct ?? 0))
  }

  const backend = Math.max(0, Math.min(100, input.backendPct ?? 0))
  // Waiting in line: nothing runs yet, so the bar does not move.
  if (status === 'queued') return backend
  const started = input.startedAtMs ?? null
  const eta =
    input.estimatedMs && input.estimatedMs > 0
      ? input.estimatedMs
      : estimateAnalysisDurationMs(input.instanceCount)
  const now = input.nowMs ?? Date.now()

  let timeBased = 0
  if (started != null && eta > 0) {
    const elapsed = Math.max(0, now - started)
    // Ease-out so early movement is visible; never reach 100 on time alone.
    const raw = elapsed / eta
    timeBased = Math.min(97, (1 - Math.exp(-2.2 * raw)) * 100)
  }

  // Once the backend reports a real percentage, that is the number everywhere (header pill and
  // processing page start their clocks at different moments, so any time-based lead made them
  // disagree, e.g. 95% vs 36% on a slow run). The time curve only fills the wait before the
  // first checkpoint.
  const lead = backend > 0 ? backend : MAX_BEFORE_FIRST_CHECKPOINT
  const blended = Math.max(backend, Math.min(timeBased, lead))
  if (status === 'running' || status === 'cancel_requested') {
    return Math.min(97, Math.max(backend, blended))
  }
  return Math.min(97, blended)
}
