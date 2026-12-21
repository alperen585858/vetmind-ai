import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePagedRows, type PagedRows, type RowPage, type PageRequest } from './usePagedRows'

type Row = { id: string }
const page = (ids: string[], total = 5): RowPage<Row> => ({ items: ids.map(id => ({ id })), total })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let tree: ReactTestRenderer | undefined
let state!: PagedRows<Row>
const fetch = vi.fn<(key: string, req: PageRequest) => Promise<RowPage<Row>>>()
function Probe({ query }: { query: string | null }) {
  state = usePagedRows(query, req => fetch(query!, req), 2)
  return null
}
async function mount(query: string | null = 'a') {
  await act(async () => { tree = create(React.createElement(Probe, { query })) })
}
async function switchTo(query: string | null) {
  await act(async () => tree!.update(React.createElement(Probe, { query })))
}
beforeEach(() => fetch.mockReset())
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined })

it('cancels a pending next page on filter change without locking the replacement query', async () => {
  const late = deferred<RowPage<Row>>()
  fetch.mockResolvedValueOnce(page(['a1', 'a2']))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(page(['b1', 'b2']))
    .mockResolvedValueOnce(page(['b3', 'b4']))
  await mount()
  await act(async () => state.loadMore())
  expect(state.loadingMore).toBe(true)
  const signal = fetch.mock.calls[1][1].signal
  await switchTo('b')
  expect(signal?.aborted).toBe(true)
  expect(state.rows).toEqual(page(['b1', 'b2']).items)
  expect(state.loadingMore).toBe(false)
  await act(async () => late.resolve(page(['a3', 'a4'])))
  expect(state.rows).toEqual(page(['b1', 'b2']).items)
  await act(async () => state.loadMore())
  expect(state.rows.map(r => r.id)).toEqual(['b1', 'b2', 'b3', 'b4'])
  expect(fetch.mock.calls[3][1].offset).toBe(2)
})

it('rejects duplicate clicks synchronously and advances by raw server rows', async () => {
  const late = deferred<RowPage<Row>>()
  fetch.mockResolvedValueOnce(page(['1', '2'], 6))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(page(['4', '5'], 6))
  await mount()
  await act(async () => { state.loadMore(); state.loadMore() })
  expect(fetch).toHaveBeenCalledTimes(2)
  await act(async () => late.resolve(page(['2', '3'], 6)))
  expect(state.rows.map(r => r.id)).toEqual(['1', '2', '3'])
  expect(state.remaining).toBe(2)
  await act(async () => state.loadMore())
  expect(fetch.mock.calls[2][1].offset).toBe(4)
  expect(state.remaining).toBe(0)
  await act(async () => state.loadMore())
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('blocks next-page requests until the first page resolves', async () => {
  const first = deferred<RowPage<Row>>()
  fetch.mockReturnValueOnce(first.promise)
  await mount()
  expect(state.loading).toBe(true)
  await act(async () => state.loadMore())
  expect(fetch).toHaveBeenCalledTimes(1)
  await act(async () => first.resolve(page(['1', '2'])))
  expect(state.loading).toBe(false)
})

it('preserves rows after a next-page error and retries the same offset', async () => {
  fetch.mockResolvedValueOnce(page(['1', '2'], 4))
    .mockRejectedValueOnce(new Error('network unavailable'))
    .mockResolvedValueOnce(page(['3', '4'], 4))
  await mount()
  await act(async () => state.loadMore())
  expect(state.rows.map(r => r.id)).toEqual(['1', '2'])
  expect(state.error).toBe('network unavailable')
  expect(state.loadingMore).toBe(false)
  await act(async () => state.loadMore())
  expect(fetch.mock.calls[2][1].offset).toBe(2)
  expect(state.error).toBeNull()
  expect(state.remaining).toBe(0)
})

it('reload cancels a pending batch and does not append its late result', async () => {
  const late = deferred<RowPage<Row>>()
  fetch.mockResolvedValueOnce(page(['1', '2']))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(page(['new1', 'new2'], 2))
  await mount()
  await act(async () => state.loadMore())
  await act(async () => state.reload())
  expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true)
  await act(async () => late.resolve(page(['3', '4'])))
  expect(state.rows.map(r => r.id)).toEqual(['new1', 'new2'])
  expect(state.loadingMore).toBe(false)
})

it('switching to null clears data and aborts the old request', async () => {
  const first = deferred<RowPage<Row>>()
  fetch.mockReturnValueOnce(first.promise)
  await mount()
  await switchTo(null)
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true)
  await act(async () => first.resolve(page(['old'])))
  expect(state.rows).toEqual([])
  expect(state.loading).toBe(false)
  expect(state.remaining).toBe(0)
})

it('handles repeated IDs inside a page without rendering duplicate keys', async () => {
  fetch.mockResolvedValueOnce(page(['same', 'same'], 2))
  await mount()
  expect(state.rows.map(r => r.id)).toEqual(['same'])
  expect(state.remaining).toBe(0)
})

it('keeps the offset retriable if the server returns an unexpected empty middle page', async () => {
  fetch.mockResolvedValueOnce(page(['1', '2'], 4))
    .mockResolvedValueOnce(page([], 4))
    .mockResolvedValueOnce(page(['3', '4'], 4))
  await mount()
  await act(async () => state.loadMore())
  expect(state.error).toBeTruthy()
  expect(state.remaining).toBe(2)
  await act(async () => state.loadMore())
  expect(fetch.mock.calls[2][1].offset).toBe(2)
  expect(state.remaining).toBe(0)
})
