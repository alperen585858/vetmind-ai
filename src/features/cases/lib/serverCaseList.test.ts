import { afterEach, describe, expect, it, vi } from 'vitest'
import { caseListParams, downloadCaseListCsv, pageCaseList } from './caseListApi'
import { AWAITING_REPORT_FILTER, OVERDUE_FILTER } from '../../../shared/lib/caseStatusMap'
import { toCaseListFilters, type ListFilterState } from './serverCaseList'

const none: ListFilterState = { status: '', species: '', modality: '', expert: '', sender: '', urgentOnly: false, q: '' }

describe('toCaseListFilters (#343)', () => {
  it('hides cancelled drafts unless their own filter is on', () => {
    expect(toCaseListFilters(none)).toEqual({ exclude_status: ['cancelled'] })
    expect(toCaseListFilters({ ...none, status: 'iptal' })).toEqual({ status: ['cancelled'] })
  })

  it('maps the status groups to the same rules as the cards', () => {
    expect(toCaseListFilters({ ...none, status: AWAITING_REPORT_FILTER })).toEqual({
      exclude_status: ['approved', 'cancelled', 'rejected'],
    })
    expect(toCaseListFilters({ ...none, status: OVERDUE_FILTER })).toEqual({ overdue: true })
    expect(toCaseListFilters({ ...none, status: 'failed' })).toEqual({ status: ['failed', 'rejected'] })
    expect(toCaseListFilters({ ...none, status: 'taslak' })).toEqual({
      status: ['created', 'awaiting_classification_confirmation'],
    })
  })

  it('has no server rows for a browser-only status', () => {
    expect(toCaseListFilters({ ...none, status: 'isleniyor' })).toBeNull()
  })

  it('urgent = STAT or urgent priority and not finished', () => {
    expect(toCaseListFilters({ ...none, urgentOnly: true })).toEqual({
      priority: ['stat', 'urgent'],
      exclude_status: ['approved', 'cancelled', 'rejected'],
    })
  })

  it('passes species, modality, expert, sender and search', () => {
    expect(
      toCaseListFilters({ ...none, species: 'Kedi', modality: 'CT', expert: 'rad@x', sender: 'vet@x', q: '  Pamuk ' }),
    ).toEqual({
      exclude_status: ['cancelled'],
      species: ['feline'],
      modality: ['CT'],
      assigned_to: 'rad@x',
      submitted_by: 'vet@x',
      q: 'Pamuk',
    })
  })
})

describe('case list requests', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('repeats list parameters and leaves empty ones out', () => {
    const p = caseListParams({ status: ['failed', 'rejected'], exclude_status: [], overdue: true, q: ' ' })
    expect(p.getAll('status')).toEqual(['failed', 'rejected'])
    expect(p.has('exclude_status')).toBe(false)
    expect(p.get('overdue')).toBe('true')
    expect(p.has('q')).toBe(false)
  })

  it('asks for exactly one page with the filters', async () => {
    const fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'X-Total-Count': '10000' } }))
    vi.stubGlobal('fetch', fetch)
    const page = await pageCaseList({ limit: 50 }, { species: ['canine'], exclude_status: ['cancelled'] })
    expect(fetch).toHaveBeenCalledTimes(1)
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0], 'http://x')
    expect(url.pathname).toMatch(/\/cases$/)
    expect(url.searchParams.get('limit')).toBe('50')
    expect(url.searchParams.get('species')).toBe('canine')
    expect(url.searchParams.get('exclude_status')).toBe('cancelled')
    expect(page.total).toBe(10000)
  })

  it('a failed page request throws instead of returning an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"boom"}', { status: 500 })))
    await expect(pageCaseList({ limit: 50 }, {})).rejects.toThrow()
  })

  it('downloads the CSV from the server with the language and the viewer offset', async () => {
    const fetch = vi.fn(async () => new Response('﻿Case no;Patient\r\n', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const blob = await downloadCaseListCsv({ status: ['approved'] }, 'en')
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0], 'http://x')
    expect(url.pathname).toMatch(/\/cases\/export\.csv$/)
    expect(url.searchParams.get('status')).toBe('approved')
    expect(url.searchParams.get('lang')).toBe('en')
    expect(url.searchParams.has('utc_offset_minutes')).toBe(true)
    expect(await blob.text()).toContain('Case no')
  })
})
