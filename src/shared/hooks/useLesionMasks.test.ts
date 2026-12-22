import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { LesionMask } from '../api/lesionMasks'
import { useLesionMasks } from './useLesionMasks'

const api = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() }))
vi.mock('../api/lesionMasks', () => ({
  listLesionMasks: api.list,
  addLesionMask: api.add,
  updateLesionMask: api.update,
  deleteLesionMask: api.remove,
}))
const page = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
vi.stubGlobal('window', page)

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
function Probe({ id, reader, locked }: { id: string; reader: string; locked: boolean }) {
  state = useLesionMasks(id, reader, { enabled: true, locked })
  return null
}
const show = (id: string, reader = 'r1', locked = false) =>
  act(async () => {
    if (tree) tree.update(createElement(Probe, { id, reader, locked }))
    else tree = create(createElement(Probe, { id, reader, locked }))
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

it('asks before the tab closes while any case has an unsaved painting', async () => {
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  await show('B')
  expect(page.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  expect(page.removeEventListener).not.toHaveBeenCalled()
  await show('A')
  await act(async () => state.discard())
  expect(page.removeEventListener).toHaveBeenCalled()
})

it('does not lose strokes or save twice when the page is left during a save', async () => {
  let finish!: (rows: LesionMask[]) => void
  api.add.mockReturnValueOnce(new Promise<LesionMask[]>((r) => { finish = r }))
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  await act(async () => { void state.save() })
  await show('B')
  await show('A')
  expect(state.saving).toBe(true)
  act(() => state.paint(slice('b'), [0, 2])) // the brush is off; nothing is taken and dropped later
  await act(async () => state.save())
  expect(api.add).toHaveBeenCalledTimes(1)
  api.list.mockResolvedValue([kept])
  await act(async () => finish([kept]))
  expect([state.saving, state.draft.slices.size]).toEqual([false, 0])
  expect(state.masks).toEqual([kept])
})

it('keeps a correction as its own lesion when the kept one changed elsewhere', async () => {
  api.list.mockResolvedValue([kept])
  await show('D')
  act(() => state.edit(kept))
  act(() => state.paint(slice('a'), [0, 3]))
  api.update.mockRejectedValueOnce(new ApiError({ status: 409, message: 'changed', code: 'mask_changed' }))
  await act(async () => state.save())
  expect([state.draft.slices.size, state.draft.maskId, state.dirty]).toEqual([1, null, true])
  api.add.mockResolvedValueOnce([kept])
  await act(async () => state.save())
  expect(api.add).toHaveBeenCalledTimes(1)
})

it('lets go of an unsaved painting once the report is approved', async () => {
  await show('A')
  act(() => state.paint(slice('a'), [0, 2]))
  await show('A', 'r1', true)
  expect([state.dirty, state.draft.slices.size]).toEqual([false, 0])
  expect(page.removeEventListener).toHaveBeenCalled()
})
