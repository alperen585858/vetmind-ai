import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LesionMask } from '../api/lesionMasks'
import { useLesionMasks } from './useLesionMasks'

const api = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() }))
vi.mock('../api/lesionMasks', () => ({
  listLesionMasks: api.list,
  addLesionMask: api.add,
  updateLesionMask: api.update,
  deleteLesionMask: api.remove,
}))
vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })

const slice = (sop: string) => ({ sopInstanceUid: sop, frameIndex: 0, rows: 4, columns: 4, seriesUid: 's1' })
const kept = {
  mask_id: 'm1',
  revision: 2,
  label: 'Kitle',
  series_instance_uid: 's1',
  slices: [{ sop_instance_uid: 'a', frame_index: 0, rows: 4, columns: 4, runs: [0, 1] }],
} as unknown as LesionMask

let state: ReturnType<typeof useLesionMasks>
let tree: ReactTestRenderer
function Probe({ id, reader }: { id: string; reader: string }) {
  state = useLesionMasks(id, reader, true)
  return null
}
const show = (id: string, reader = 'r1') =>
  act(async () => {
    if (tree) tree.update(createElement(Probe, { id, reader }))
    else tree = create(createElement(Probe, { id, reader }))
  })
beforeEach(() => {
  vi.resetAllMocks()
  api.list.mockResolvedValue([])
})
afterEach(async () => {
  await act(async () => state.discard())
})

it('undoes stroke by stroke and saves what is left', async () => {
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  act(() => state.paint(slice('b'), [4, 2]))
  act(() => state.rename(' Kitle '))
  act(() => state.undo())
  expect([...state.draft.slices.keys()]).toEqual(['a#0'])
  api.add.mockResolvedValueOnce([kept])
  await act(async () => state.save())
  expect(api.add).toHaveBeenCalledWith('A', {
    label: 'Kitle',
    slices: [{ sop_instance_uid: 'a', frame_index: 0, rows: 4, columns: 4, runs: [0, 2] }],
  })
  expect(state.masks).toEqual([kept])
  expect([state.dirty, state.draft.slices.size]).toEqual([false, 0])
})

it('keeps the painting when saving fails', async () => {
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  api.add.mockRejectedValueOnce(new Error('offline'))
  await act(async () => state.save())
  expect(state.failure?.kind).toBe('save')
  expect([state.dirty, state.draft.slices.size, state.saving]).toEqual([true, 1, false])
})

it('keeps an unsaved painting with its own case and reader', async () => {
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  await show('B')
  expect(state.draft.slices.size).toBe(0)
  await show('A', 'r2')
  expect(state.draft.slices.size).toBe(0)
  await show('A')
  expect(state.draft.slices.size).toBe(1)
})

it('corrects a kept lesion from the revision it was opened at', async () => {
  api.list.mockResolvedValue([kept])
  await show('C')
  act(() => state.edit(kept))
  expect(state.dirty).toBe(false)
  act(() => state.paint(slice('a'), [0, 3]))
  api.update.mockResolvedValueOnce([kept])
  await act(async () => state.save())
  expect(api.update).toHaveBeenCalledWith('C', 'm1', expect.objectContaining({ revision: 2, label: 'Kitle' }))
})
