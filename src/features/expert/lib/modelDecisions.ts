import type { BackendModelDecision } from '../../../shared/types'

/** Latest decision per thread and reviewer; withdrawn ones drop out. Input is oldest first. */
export function currentDecisions(history: BackendModelDecision[]): BackendModelDecision[] {
  const latest = new Map<string, BackendModelDecision>()
  for (const d of history) latest.set(`${d.thread_id}\u0000${d.reviewer_id}`, d)
  return [...latest.values()].filter((d) => !d.withdrawn)
}

export const findingThread = (runId: string, index: number) => `${runId}#${index}`

/** Same form as ``conflict_thread`` in backend/app/services/model_decisions.py. */
export const conflictThread = (jobId: string, key: string) => `${jobId}/${key}`
