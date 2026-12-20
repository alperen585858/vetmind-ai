import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import en from '../../../i18n/en.json'
import tr from '../../../i18n/tr.json'
import type { ModelReviewArea, ModelReviewSummary } from '../../../shared/types'
import { areaModels, areaRows, cellParts } from './reviewAreas'

const area = (by: 'region' | 'finding', name: string, incorrect: number, missed: number | null = null): ModelReviewArea => ({
  by, name, correct: 1, partially_correct: 0, incorrect, missed,
})
const model = (model_id: string, areas: ModelReviewArea[]) => ({ model_id, model_version: '1', source: 'mock', areas }) as unknown as ModelReviewSummary['models'][number]

it('puts the place with most recorded errors first and keeps a model without decisions apart from zero', () => {
  const data = {
    models: [
      model('a', [area('region', 'BRAIN', 1, 0), area('region', 'CERVICAL', 0, 3), area('finding', 'IVDD', 1)]),
      model('b', [area('region', 'BRAIN', 1, 0)]),
      model('c', []),
    ],
  } as unknown as ModelReviewSummary
  const models = areaModels(data)
  expect(models.map((m) => m.model_id)).toEqual(['a', 'b'])
  const rows = areaRows(models, 'region')
  expect(rows.map((r) => r.name)).toEqual(['CERVICAL', 'BRAIN'])
  expect(rows[0]!.cells[1]).toBeNull()
  expect(areaRows(models, 'finding').map((r) => r.name)).toEqual(['IVDD'])
})

it('a place with only missed findings shows no "0 of 0 decisions" line', () => {
  expect(cellParts({ ...area('region', 'BRAIN', 0, 2), correct: 0 })).toEqual(['missed'])
  expect(cellParts(area('region', 'BRAIN', 1, 2))).toEqual(['wrong', 'missed'])
  expect(cellParts({ ...area('region', 'BRAIN', 0), partially_correct: 1 })).toEqual(['wrong', 'partly'])
})

it('has a name in both languages for every kind the backend can send', () => {
  const yaml = readFileSync('backend/app/models/finding_ontology.yaml', 'utf8').split('opposing_pairs:')[0]!
  const families = [...yaml.matchAll(/^ {2}([A-Z_]+):$/gm)].map((m) => m[1]!)
  expect(families.length).toBeGreaterThan(5)
  for (const lang of [tr, en]) for (const k of [...families, 'OTHER']) expect((lang.modelAreas.kind as Record<string, string>)[k], k).toBeTruthy()
})
