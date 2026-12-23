import type { BackendCaseModelRuns, BackendFinding, BackendModelRun } from '../../../shared/types'

export type SourceBadge = 'mock' | 'real' | 'mixed' | 'manual' | 'unknown' | 'mismatch'

/** Mock/real label of a run. Never "real" unless the registry agrees with the output. */
export function sourceBadge(run: BackendModelRun): SourceBadge {
  const declared = run.declared_source_kind?.toLowerCase()
  const reported = run.source_kind?.toLowerCase()
  if (declared && reported && declared !== reported) return 'mismatch'
  // "Real" needs the model registry: an output alone cannot vouch for itself.
  if (reported === 'real' && !declared) return 'unknown'
  const kind = reported || declared
  return kind === 'mock' || kind === 'real' || kind === 'mixed' || kind === 'manual' ? kind : 'unknown'
}

/** Banner over the whole comparison: anything that is not verified real counts as demo. */
export function overallSource(runs: BackendModelRun[]): 'real' | 'mock' | 'mixed' | 'unknown' {
  const used = runs.filter((r) => r.outcome !== 'not_run').map(sourceBadge)
  if (!used.length) return 'unknown'
  if (used.every((k) => k === 'real')) return 'real'
  if (used.every((k) => k === 'mock')) return 'mock'
  return used.some((k) => k === 'real' || k === 'mixed' || k === 'mismatch') ? 'mixed' : 'unknown'
}

export type RowKind = 'conflict' | 'same' | 'similar' | 'differs' | 'single' | 'only_model'

export type CompareRow = {
  key: string
  kind: RowKind
  reasonCodes: string[]
  /** model_id → findings of that model in this row (empty: it reported none here). */
  cells: Record<string, BackendFinding[]>
  /** Conflict rows: the backend row this is (its key takes a radiologist decision). */
  conflictKey?: string
  resolved?: boolean
}

const norm = (s: string) => s.trim().toLowerCase().split(/\s+/).join(' ')
const ORDER: Record<RowKind, number> = { conflict: 0, differs: 1, similar: 2, single: 3, same: 4, only_model: 5 }

/** Runs that returned an answer to compare. A failed model has no say, so it has no column. */
export function comparableRuns(entry: BackendCaseModelRuns): BackendModelRun[] {
  return entry.runs.filter((r) => r.outcome === 'findings' || r.outcome === 'no_findings' || r.outcome === 'inconclusive')
}

/**
 * One row per thing the models reported. Conflicts and matches (same kind and place in other words)
 * come from the backend; other findings are put together only when code and location text are the
 * same. Agreement is not proof of anything, and a model without a finding in a row did not say
 * "absent".
 */
export function compareRows(entry: BackendCaseModelRuns): CompareRow[] {
  const runs = comparableRuns(entry)
  const items = runs.flatMap((r) => (r.output?.findings ?? []).map((f) => ({ model: r.model_id, f })))
  const id = (model: string, findingId: string) => `${model}\u0000${findingId}`

  // A finding may be in several conflicts: those conflicts become one row.
  const parent = new Map<string, string>()
  const find = (k: string): string => {
    let cur = k
    while (parent.get(cur) !== undefined) cur = parent.get(cur)!
    return cur
  }
  const reasons = new Map<string, Set<string>>()
  for (const c of entry.conflicts) {
    const keys = c.members.map((m) => id(m.model_id, m.finding_id))
    for (const k of keys) {
      if (!reasons.has(k)) reasons.set(k, new Set())
      c.reason_codes.forEach((code) => reasons.get(k)!.add(code))
      const a = find(keys[0]!)
      const b = find(k)
      if (a !== b) parent.set(b, a)
    }
  }

  const matched = new Map<string, number>()
  entry.matches?.forEach((m, i) => m.members.forEach((x) => matched.set(id(x.model_id, x.finding_id), i)))

  const doubted = new Map<string, string[]>()
  entry.doubts?.forEach((d) => d.members.forEach((x) => doubted.set(id(x.model_id, x.finding_id), d.reason_codes)))

  const rows = new Map<string, CompareRow>()
  for (const { model, f } of items) {
    const own = id(model, f.finding_id)
    const inConflict = reasons.has(own)
    const match = matched.get(own)
    const key = inConflict
      ? `c:${find(own)}`
      : match !== undefined
        ? `m:${match}`
        : `f:${norm(f.finding_code)}|${norm(f.anatomical_location)}`
    let row = rows.get(key)
    if (!row) {
      row = { key, kind: inConflict ? 'conflict' : 'single', reasonCodes: [], cells: {} }
      for (const r of runs) row.cells[r.model_id] = []
      rows.set(key, row)
    }
    row.cells[model]!.push(f)
    if (inConflict) row.reasonCodes = [...new Set([...row.reasonCodes, ...reasons.get(own)!])]
  }

  for (const row of rows.values()) {
    if (row.kind === 'conflict') continue
    if (runs.length < 2) {
      row.kind = 'only_model'
      continue
    }
    const reported = Object.values(row.cells).filter((c) => c.length)
    if (reported.length < 2) continue
    if (row.key.startsWith('m:')) {
      row.kind = new Set(reported.flat().map((f) => f.finding_status)).size === 1 ? 'similar' : 'differs'
      continue
    }
    const says = new Set(reported.flat().map((f) => `${f.finding_status}|${f.laterality ?? 'UNKNOWN'}`))
    const doubts = Object.entries(row.cells).flatMap(([model, cell]) => cell.flatMap((f) => doubted.get(id(model, f.finding_id)) ?? []))
    row.reasonCodes = [...new Set(doubts)]
    row.kind = says.size === 1 && !doubts.length ? 'same' : 'differs'
  }
  // The backend names each conflict row; a screen row is the backend row it shares a finding with.
  for (const row of rows.values()) {
    if (row.kind !== 'conflict') continue
    const own = new Set(Object.entries(row.cells).flatMap(([model, cell]) => cell.map((f) => id(model, f.finding_id))))
    const backend = entry.conflict_rows?.find((r) => r.members.some((m) => own.has(id(m.model_id, m.finding_id))))
    if (backend) {
      row.conflictKey = backend.key
      row.resolved = backend.resolved
    }
  }
  return [...rows.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
}

export type Agreement = {
  models: number
  /** Started but gave no answer. */
  noAnswer: number
  /** Do not read this kind of study (not a failure). */
  unsupported: number
  conflicts: number
  /** Conflicts a radiologist has decided. */
  resolved: number
  differs: number
  agree: number
  single: number
}

/** The comparison in numbers, counted from the rows of the Models tab. Null: nothing to compare. */
export function agreementOf(entry: BackendCaseModelRuns | undefined): Agreement | null {
  if (!entry) return null
  const models = comparableRuns(entry).length
  const noAnswer = entry.runs.filter((r) => r.outcome === 'failed' || r.outcome === 'timed_out').length
  // Not a failure: the model does not read this kind of study.
  const unsupported = entry.runs.filter((r) => r.outcome === 'unsupported').length
  if (models + noAnswer + unsupported < 2) return null
  const out: Agreement = { models, noAnswer, unsupported, conflicts: 0, resolved: 0, differs: 0, agree: 0, single: 0 }
  for (const row of compareRows(entry)) {
    // A model that contradicts only itself is not a disagreement between models.
    if (Object.values(row.cells).filter((c) => c.length).length < 2) out.single += 1
    else if (row.kind === 'conflict') {
      out.conflicts += 1
      if (row.resolved) out.resolved += 1
    }
    else if (row.kind === 'differs') out.differs += 1
    else out.agree += 1
  }
  return out
}

/** The analysis the draft rests on; not the latest one while that runs, or when it was cancelled or failed. */
export function reportSource(entries: BackendCaseModelRuns[] | null | undefined): BackendCaseModelRuns | undefined {
  return entries?.find((e) => e.is_report_source) ?? entries?.find((e) => e.is_latest)
}

/** Keys of that analysis' conflict rows no reviewer has decided: approval waits on these. */
export function openConflictKeys(entries: BackendCaseModelRuns[] | undefined): string[] {
  return (reportSource(entries)?.conflict_rows ?? []).filter((r) => !r.resolved).map((r) => r.key)
}
