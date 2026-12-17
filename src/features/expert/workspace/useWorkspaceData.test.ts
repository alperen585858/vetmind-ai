import React from 'react'
import { create, act, type ReactTestRenderer } from 'react-test-renderer'
import { expect, test, vi } from 'vitest'
import type { VetCase } from '../../../shared/types'
const m = vi.hoisted(() => ({ fetch: vi.fn(), t: (k: string) => k }))
vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: m.t }) }))
vi.mock('../../../shared/shell/AppContext', () => ({ useApp: () => ({}) }))
vi.mock('../../../shared/api', () => ({ fetchCaseDicomFiles: m.fetch, BackendUnavailableError: class extends Error {}, PollingCancelledError: class extends Error {} }))
vi.mock('../../../shared/lib/dicomPreview', () => ({ buildDicomPreviews: async (files: File[]) => files.map(f => ({ ok: true, fileName: f.name })) }))
import { useCaseFrames } from './useWorkspaceData'

test('expert can load beyond 96 files and resets budget when switching cases', async () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ filename: `${i}.dcm` }))
  m.fetch.mockImplementation(async (_id, _limit, pick) => pick(files).map((i: number) => new File(['x'], files[i].filename)))
  let state!: ReturnType<typeof useCaseFrames>
  function Harness({ id }: { id: string }) {
    state = useCaseFrames({ id, fromBackend: true } as VetCase)
    return null
  }
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Harness, { id: 'case-one' })) })
  expect(state.frames).toHaveLength(96)
  expect(state.hasMore).toBe(true)
  await act(async () => state.loadMore())
  expect(state.frames).toHaveLength(100)
  expect(state.frames[99].fileName).toBe('99.dcm')
  expect(state.hasMore).toBe(false)
  await act(async () => tree.update(React.createElement(Harness, { id: 'case-two' })))
  expect(state.frames).toHaveLength(96)
  await act(async () => tree.unmount())
})

test("while the next case loads, the previous patient's images are never handed to the viewer", async () => {
  const files = Array.from({ length: 3 }, (_, i) => ({ filename: `${i}.dcm` }))
  let release!: () => void
  m.fetch.mockImplementation(async (id: string, _limit, pick) => {
    if (id === 'case-two') await new Promise<void>((r) => { release = r })
    return pick(files).map((i: number) => new File(['x'], `${id}-${files[i].filename}`))
  })
  let state!: ReturnType<typeof useCaseFrames>
  const seen: string[][] = []
  function Harness({ id }: { id: string }) {
    state = useCaseFrames({ id, fromBackend: true } as VetCase)
    seen.push(state.frames.map((f) => f.fileName))
    return null
  }
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Harness, { id: 'case-one' })) })
  expect(state.frames[0].fileName).toBe('case-one-0.dcm')
  seen.length = 0
  await act(async () => tree.update(React.createElement(Harness, { id: 'case-two' })))
  // From the very first render of case two on, nothing of case one is shown.
  expect(seen.flat().some((n) => n.startsWith('case-one'))).toBe(false)
  expect(state.frames).toHaveLength(0)
  await act(async () => release())
  expect(state.frames.map((f) => f.fileName)).toEqual(['case-two-0.dcm', 'case-two-1.dcm', 'case-two-2.dcm'])
  await act(async () => tree.unmount())
})
