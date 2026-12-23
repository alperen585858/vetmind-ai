import { describe, expect, it } from 'vitest'
import type { BackendModelReadiness, BackendModelReadinessEntry } from '../../../shared/api/admin'
import type { ModelReviewSummary } from '../../../shared/types'
import { modelInventory } from './modelInventory'

function entry(model_id: string, source_kind: string, enabled = true): BackendModelReadinessEntry {
  return {
    model_id, version: '1', species: [], modalities: ['MR'], body_regions: ['brain'], input_requirements: [],
    task_capabilities: [], availability: 'available', source_kind, allows_pixel_analysis: false, adapter_kind: 'x',
    enabled, adapter_registered: true, description: '', resource_hint: '', timeout_s: 1, input_contract_id: 'c',
    output_schema_version: '1', blockers: enabled ? [] : ['disabled'],
  }
}

const READINESS: BackendModelReadiness = {
  schema_version: '1', model_count: 3, enabled_count: 2, pixel_analysis_default: false, note: '',
  models: [entry('mock-brain', 'mock'), entry('probe', 'mock', false), entry('vlm-a', 'real')],
}

function model(model_id: string, version: string, outcomes: Record<string, number>, held = 0, not_held = 0) {
  return {
    model_id, model_version: version, source: 'real', outcomes, median_duration_ms: null, reviewed_cases: 0,
    fully_reviewed_cases: 0, reviewers: 0, verdicts: {} as never, missed_records: 0,
    conflicts: { held, not_held, neither: 0, cannot_tell: 0 }, correct_share: null, correct_share_ci95: null,
  }
}

const SUMMARY: ModelReviewSummary = {
  min_decided_for_rate: 10, min_cases_for_rate: 5, pairs: [],
  models: [
    model('vlm-a', '1', { findings: 3, no_findings: 1, failed: 1 }, 2, 1),
    model('vlm-a', '2', { timed_out: 2, findings: 1 }, 1, 0),
  ],
}

describe('modelInventory', () => {
  it('lists every registered model, real and enabled first, with totals', () => {
    const inv = modelInventory(READINESS, SUMMARY)
    expect(inv.rows.map((r) => r.modelId)).toEqual(['vlm-a', 'mock-brain', 'probe'])
    expect(inv).toMatchObject({ total: 3, real: 1, enabled: 2 })
    expect(inv.rows[2]).toMatchObject({ kind: 'mock', enabled: false, blockers: ['disabled'] })
  })

  it('adds up the runs and conflict decisions of all versions of a model', () => {
    const vlm = modelInventory(READINESS, SUMMARY).rows[0]
    expect(vlm).toMatchObject({ runs: 8, answered: 5, failed: 3, conflictsHeld: 3, conflictsNotHeld: 1 })
  })

  it('shows zero for a model that never ran, and unknown when the counts could not be loaded', () => {
    expect(modelInventory(READINESS, SUMMARY).rows[1]).toMatchObject({ runs: 0, conflictsHeld: 0 })
    expect(modelInventory(READINESS, null).rows[0]).toMatchObject({ runs: null, conflictsHeld: null })
  })
})
