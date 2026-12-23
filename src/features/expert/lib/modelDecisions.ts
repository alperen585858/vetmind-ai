import type { BackendCaseModelRuns, BackendModelDecision, ConflictChoice, ModelDecisionInput } from '../../../shared/types'

/** Latest decision per thread and reviewer; withdrawn ones drop out. Input is oldest first. */
export function currentDecisions(history: BackendModelDecision[]): BackendModelDecision[] {
  const latest = new Map<string, BackendModelDecision>()
  for (const d of history) latest.set(`${d.thread_id}\u0000${d.reviewer_id}`, d)
  return [...latest.values()].filter((d) => !d.withdrawn)
}

export const findingThread = (runId: string, index: number) => `${runId}#${index}`

/** Same form as ``conflict_thread`` in backend/app/services/model_decisions.py. */
export const conflictThread = (jobId: string, key: string) => `${jobId}/${key}`

/** A button of the conflict decision: "model:<id>", "none" or "cannot_tell". */
export type ConflictButton = `model:${string}` | Exclude<ConflictChoice, 'model'>

/** Which button the caller's current decision presses; null when there is none. */
export function pressedConflictButton(mine: BackendModelDecision | undefined): ConflictButton | null {
  if (!mine?.conflict_choice) return null
  return mine.conflict_choice === 'model' ? `model:${mine.right_model_id ?? ''}` : mine.conflict_choice
}

/** Request for a click: pressing the button already pressed takes the decision back. */
export function conflictRequest(
  conflictKey: string,
  button: ConflictButton,
  pressed: ConflictButton | null,
  note: string,
): Omit<ModelDecisionInput, 'job_id'> {
  const target = { kind: 'conflict' as const, conflict_key: conflictKey }
  if (button === pressed) return { ...target, withdraw: true }
  if (button.startsWith('model:')) return { ...target, conflict_choice: 'model', right_model_id: button.slice(6), note }
  return { ...target, conflict_choice: button as Exclude<ConflictChoice, 'model'>, note }
}

/**
 * Current conflict decisions of this analysis whose key is no longer a conflict row (the conflict
 * rule changed). They are kept, shown as outdated, and count for nothing. Empty when the backend
 * sends no rows (older backend): then nothing can be judged.
 */
export function outdatedConflictDecisions(entry: BackendCaseModelRuns, decisions: BackendModelDecision[]): BackendModelDecision[] {
  if (!entry.conflict_rows) return []
  const live = new Set(entry.conflict_rows.map((r) => r.key))
  return currentDecisions(decisions.filter((d) => d.kind === 'conflict' && d.job_id === entry.job_id)).filter(
    (d) => !d.conflict_key || !live.has(d.conflict_key),
  )
}
