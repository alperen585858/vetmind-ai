import { expect, test } from 'vitest'
import type { BackendDraftReport, BackendRagCitation } from '../../../shared/types'
import { canFoldSources, isAiDraft, reportSources } from './reportSources'

const passage = (source_id: string, title: string): BackendRagCitation => ({
  source_id, title, section: `${title} bölümü`, passage: `${title} metni`, score: 0.6,
})

const draft = (part: Partial<BackendDraftReport>) => part as BackendDraftReport

test('lists the passages the draft cites, by their [S#] label in order', () => {
  const out = reportSources(draft({
    rag_citations: [passage('kb-2', 'Hidrosefali'), passage('kb-9', 'Ventrikül'), passage('kb-5', 'Ödem')],
    used_passage_ids: ['kb-9', 'kb-2'],
    citation_map: { F1: 'finding-1', S2: 'kb-2', S1: 'kb-9' },
  }))
  expect(out?.state).toBe('cited')
  expect(out?.items.map((i) => [i.alias, i.title])).toEqual([['S1', 'Ventrikül'], ['S2', 'Hidrosefali']])
})

test('a draft that searched but found nothing says so', () => {
  expect(reportSources(draft({ rag_citations: [] }))).toEqual({ state: 'none', items: [], limited: false })
})

test('a draft without any record of a search does not claim that none was used', () => {
  expect(reportSources(draft({}))).toEqual({ state: 'unrecorded', items: [], limited: false })
})

test('older drafts without used_passage_ids list every retrieved passage and are marked', () => {
  const out = reportSources(draft({ rag_citations: [passage('kb-1', 'Atlas')] }))
  expect(out?.state).toBe('retrieved')
  expect(out?.items).toEqual([{ alias: null, title: 'Atlas', section: 'Atlas bölümü', passage: 'Atlas metni' }])
})

test('no AI draft: nothing to show', () => {
  expect(reportSources(null)).toBeNull()
  expect(reportSources(undefined)).toBeNull()
})

test('a search that could not read the reference book is marked limited', () => {
  const generation = (rag_search_limited: boolean | null) =>
    ({ provider_id: 'p', model_id: 'm', model_version: 'v', generated_at: '', rag_search_limited }) as BackendDraftReport['generation']
  expect(reportSources(draft({ rag_citations: [], generation: generation(true) }))).toEqual({ state: 'none', items: [], limited: true })
  expect(reportSources(draft({ rag_citations: [], generation: generation(false) }))?.limited).toBe(false)
  expect(reportSources(draft({ rag_citations: [], generation: generation(null) }))?.limited).toBe(false) // older draft
})

test('only a box without a warning may be folded away', () => {
  expect(canFoldSources({ state: 'cited', limited: false })).toBe(true)
  expect(canFoldSources({ state: 'cited', limited: true })).toBe(false)
  for (const state of ['retrieved', 'none', 'unrecorded']) expect(canFoldSources({ state, limited: false })).toBe(false)
})

test('a draft started by hand is not called an AI draft; an unknown origin is', () => {
  const from = (source_kind?: string) => draft({ generation: { source_kind } as BackendDraftReport['generation'] })
  expect(isAiDraft(from('manual'))).toBe(false)
  expect(isAiDraft(from('mock'))).toBe(true)
  expect(isAiDraft(from())).toBe(true)
  expect(isAiDraft(null)).toBe(false)
})
