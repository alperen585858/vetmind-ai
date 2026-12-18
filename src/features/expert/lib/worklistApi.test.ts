import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchWorklistCounts, pageWorklist, worklistParams, worklistQueryFor, type WorklistQuery } from './worklistApi'

// #368: the worklist tabs become server filters; one page and the counters per open.
const base: WorklistQuery = { view: 'all', q: '', modality: '', me: 'rad@x' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('worklistQueryFor', () => {
  it('asks nothing for "assigned to me" without the caller\'s id', () => {
    expect(worklistQueryFor('mine', '', '', '')).toBeNull()
  })

  it('asks for every other tab, and for "mine" once the id is known', () => {
    expect(worklistQueryFor('all', 'pax', 'MR', '')).toEqual({ view: 'all', q: 'pax', modality: 'MR', me: '' })
    expect(worklistQueryFor('mine', '', '', 'rad@x')).toEqual({ view: 'mine', q: '', modality: '', me: 'rad@x' })
  })
})

describe('worklistParams', () => {
  it('every tab reads the review queue, latest arrival first', () => {
    const p = worklistParams(base)
    expect(p.get('status')).toBe('awaiting_review')
    expect(p.get('sort')).toBe('worklist')
    expect(p.has('priority') || p.has('sla') || p.has('assigned_to')).toBe(false)
  })

  it('maps each tab to its server filter', () => {
    expect(worklistParams({ ...base, view: 'urgent' }).getAll('priority')).toEqual(['stat', 'urgent'])
    const sla = worklistParams({ ...base, view: 'sla' })
    expect(sla.get('sla')).toBe('true')
    expect(sla.get('sort')).toBe('worklist_due')
    expect(worklistParams({ ...base, view: 'mine' }).get('assigned_to')).toBe('rad@x')
  })

  it('"the models disagree" narrows any tab, and is left out when off', () => {
    const mine = worklistQueryFor('mine', '', '', 'rad@x', true)!
    expect(worklistParams(mine).get('model_conflict')).toBe('true')
    expect(worklistParams(mine).get('assigned_to')).toBe('rad@x')
    expect(worklistParams(base).has('model_conflict')).toBe(false)
  })

  it('passes search and modality through, and leaves them out when empty', () => {
    const p = worklistParams({ ...base, q: 'kedi', modality: 'CT' })
    expect(p.get('q')).toBe('kedi')
    expect(p.get('modality')).toBe('CT')
  })
})

describe('worklist requests', () => {
  it('the counters follow the "models disagree" filter', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await fetchWorklistCounts({ conflict: true })
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0], 'http://x')
    expect(url.searchParams.get('model_conflict')).toBe('true')
  })

  it('asks for exactly one page and reads the unpaged total', async () => {
    const fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'X-Total-Count': '4321' } }))
    vi.stubGlobal('fetch', fetch)
    const page = await pageWorklist({ limit: 50, offset: 100 }, { ...base, view: 'urgent' })
    expect(fetch).toHaveBeenCalledTimes(1)
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0], 'http://x')
    expect(url.pathname).toMatch(/\/cases\/worklist$/)
    expect(url.searchParams.get('limit')).toBe('50')
    expect(url.searchParams.get('offset')).toBe('100')
    expect(page.total).toBe(4321)
  })

  it('a failed page request throws instead of returning an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"boom"}', { status: 500 })))
    await expect(pageWorklist({ limit: 50 }, base)).rejects.toThrow()
  })

  it('counts follow search and modality, not the tab', async () => {
    const body = { all: 3, urgent: 1, sla: 2, mine: 0, by_modality: { MR: 3 }, by_region: { BRAIN: 3 } }
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const counts = await fetchWorklistCounts({ q: 'pax', modality: 'MR' })
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0], 'http://x')
    expect(url.pathname).toMatch(/\/cases\/worklist\/counts$/)
    expect(url.searchParams.get('q')).toBe('pax')
    expect(url.searchParams.get('modality')).toBe('MR')
    expect(counts.urgent).toBe(1)
  })
})
