import type { BackendModelReadiness } from '../../../shared/api/admin'
import type { ModelReviewSummary } from '../../../shared/types'

/** One registered model with what the server counted for it. Counts are null when not known. */
export interface InventoryRow {
  modelId: string
  version: string
  /** real = a real model (e.g. a VLM); mock = canned output; other = synthetic/manual/unknown */
  kind: 'real' | 'mock' | 'other'
  enabled: boolean
  availability: string
  blockers: string[]
  modalities: string[]
  regions: string[]
  /** Runs recorded for this model (every analysis it took part in, re-analyses included). */
  runs: number | null
  /** Runs that returned findings or "no findings". */
  answered: number | null
  /** Runs that failed or timed out. */
  failed: number | null
  conflictsHeld: number | null
  conflictsNotHeld: number | null
}

export interface Inventory {
  rows: InventoryRow[]
  total: number
  real: number
  enabled: number
}

const ANSWERED = ['findings', 'no_findings']
const FAILED = ['failed', 'timed_out']

function kindOf(source: string): InventoryRow['kind'] {
  return source === 'real' ? 'real' : source === 'mock' ? 'mock' : 'other'
}

/** Registered models (readiness) joined with their recorded runs and conflict decisions (review summary). */
export function modelInventory(readiness: BackendModelReadiness, summary: ModelReviewSummary | null): Inventory {
  const counts = new Map<string, { runs: number; answered: number; failed: number; held: number; notHeld: number }>()
  for (const m of summary?.models ?? []) {
    // The summary keeps versions apart; the inventory shows one line per model.
    const c = counts.get(m.model_id) ?? { runs: 0, answered: 0, failed: 0, held: 0, notHeld: 0 }
    for (const [outcome, n] of Object.entries(m.outcomes)) {
      c.runs += n
      if (ANSWERED.includes(outcome)) c.answered += n
      if (FAILED.includes(outcome)) c.failed += n
    }
    c.held += m.conflicts?.held ?? 0
    c.notHeld += m.conflicts?.not_held ?? 0
    counts.set(m.model_id, c)
  }
  const known = summary !== null
  const rows: InventoryRow[] = readiness.models.map((m) => {
    const c = counts.get(m.model_id)
    const n = (v: number | undefined) => (known ? (v ?? 0) : null)
    return {
      modelId: m.model_id,
      version: m.version,
      kind: kindOf(m.source_kind),
      enabled: m.enabled,
      availability: m.availability,
      blockers: m.blockers ?? [],
      modalities: m.modalities,
      regions: m.body_regions,
      runs: n(c?.runs),
      answered: n(c?.answered),
      failed: n(c?.failed),
      conflictsHeld: n(c?.held),
      conflictsNotHeld: n(c?.notHeld),
    }
  })
  const order = { real: 0, mock: 1, other: 2 }
  rows.sort(
    (a, b) =>
      Number(b.enabled) - Number(a.enabled) || order[a.kind] - order[b.kind] || a.modelId.localeCompare(b.modelId),
  )
  return {
    rows,
    total: rows.length,
    real: rows.filter((r) => r.kind === 'real').length,
    enabled: rows.filter((r) => r.enabled).length,
  }
}
