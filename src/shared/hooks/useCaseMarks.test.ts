import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCaseMarks } from './useCaseMarks'
import type { ViewerMark } from '../api/marks'

const api = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), remove: vi.fn() }))
vi.mock('../api/marks', () => ({ listViewerMarks: api.list, addViewerMark: api.add, deleteViewerMark: api.remove }))
const mark = (id: string) => ({ mark_id: id }) as ViewerMark
let state: ReturnType<typeof useCaseMarks>
let tree: ReactTestRenderer
function Probe({ id }: { id: string | null }) { state = useCaseMarks(id); return null }
async function open() { await act(async () => { tree = create(createElement(Probe, { id: 'A' })) }) }
async function change(id: string | null) { await act(async () => tree.update(createElement(Probe, { id }))) }
beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue([mark('A')]) })
afterEach(() => act(() => tree?.unmount()))

it('retains records on a failed refresh of the same case, but never from another case', async () => {
  await open()
  api.list.mockRejectedValueOnce(new Error('offline'))
  await act(async () => state.reload())
  expect(state.marks).toEqual([mark('A')])
  expect(state.failure?.kind).toBe('load')
  api.list.mockRejectedValueOnce(new Error('B offline'))
  await change('B')
  expect(state.marks).toEqual([])
  expect(state.failure?.kind).toBe('load')
  api.list.mockResolvedValueOnce([mark('B')])
  await act(async () => state.reload())
  expect(state.marks).toEqual([mark('B')])
  expect(state.failure).toBeNull()
  await change(null)
  expect(state.marks).toEqual([])
  expect(state.failure).toBeNull()
})

it('ignores old reads and writes even if the original case is revisited', async () => {
  let resolveRead!: (rows: ViewerMark[]) => void
  let resolveWrite!: (rows: ViewerMark[]) => void
  api.list.mockReturnValueOnce(new Promise<ViewerMark[]>((r) => { resolveRead = r }))
  api.remove.mockReturnValueOnce(new Promise<ViewerMark[]>((r) => { resolveWrite = r }))
  await open()
  await act(async () => { void state.remove('A') })
  api.list.mockResolvedValueOnce([mark('B')])
  await change('B')
  api.list.mockResolvedValueOnce([mark('A-new')])
  await change('A')
  await act(async () => { resolveRead([mark('A-old-read')]); resolveWrite([mark('A-old-write')]) })
  expect(state.marks).toEqual([mark('A-new')])
})

it('serializes saves of the same record so their full snapshots cannot arrive out of order', async () => {
  const both = [mark('A'), mark('B')]
  api.list.mockResolvedValueOnce(both)
  let finish!: (rows: ViewerMark[]) => void
  api.remove.mockReturnValueOnce(new Promise<ViewerMark[]>((r) => { finish = r })).mockResolvedValueOnce([])
  await open()
  await act(async () => { void state.remove('A'); void state.remove('B') })
  expect(api.remove.mock.calls).toEqual([['A', 'A']])
  await act(async () => finish([mark('B')]))
  expect(api.remove.mock.calls).toEqual([['A', 'A'], ['A', 'B']])
  expect(state.marks).toEqual([])
  expect(state.failure).toBeNull()
})

it('reads after the pending mutation if refresh was requested during a save', async () => {
  let finish!: (rows: ViewerMark[]) => void
  api.remove.mockReturnValueOnce(new Promise<ViewerMark[]>((r) => { finish = r }))
  await open()
  await act(async () => { void state.remove('A') })
  await act(async () => state.reload())
  expect(api.list).toHaveBeenCalledTimes(1)
  api.list.mockResolvedValueOnce([])
  await act(async () => finish([]))
  expect(api.list).toHaveBeenCalledTimes(2)
  expect(state.marks).toEqual([])
  expect(state.failure).toBeNull()
})

it('keeps a successful first mutation visible when the next queued mutation fails', async () => {
  api.list.mockResolvedValueOnce([mark('A'), mark('B')])
  api.remove.mockResolvedValueOnce([mark('B')]).mockRejectedValueOnce(new Error('save failed'))
  await open()
  await act(async () => { void state.remove('A'); void state.remove('B') })
  expect(state.marks).toEqual([mark('B')])
  expect(state.failure?.kind).toBe('save')
  api.list.mockResolvedValueOnce([mark('B')])
  await act(async () => state.reload())
  expect(state.marks).toEqual([mark('B')])
  expect(state.failure).toBeNull()
})
