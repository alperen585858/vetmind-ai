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
    row.kind = says.size === 1 ? 'same' : 'differs'
  }
  return [...rows.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
}
