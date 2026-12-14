import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { useCaseFrames, type CaseFramesState } from './useCaseFrames'

/** #292: comparison panels know the study's real size and load the slices after 96. */
const api = vi.hoisted(() => ({ list: vi.fn(), download: vi.fn() }))
vi.mock('../../shared/api', () => ({ listCaseDicomFiles: api.list, downloadCaseDicomFiles: api.download }))
vi.mock('../../shared/lib/dicomCaseCache', () => ({ loadCachedCaseDicomFiles: async () => null, cacheCaseDicomFiles: async () => undefined }))
vi.mock('../../shared/lib/dicomPreview', () => ({
  buildDicomPreviews: async (files: File[]) => files.map((f) => ({ fileName: f.name, ok: true })),
}))

const listing = Array.from({ length: 110 }, (_, i) => ({ index: i, filename: `s${i}.dcm` }))
let state!: CaseFramesState
function Probe() {
  state = useCaseFrames('case-1')
  return null
}

beforeEach(() => {
  api.list.mockResolvedValue({ files: listing })
  api.download.mockImplementation(async (_id: string, files: { filename: string }[]) => files.map((f) => new File(['x'], f.filename)))
})

it('shows 96 of 110 first and loads the rest on request', async () => {
  let tree!: ReturnType<typeof create>
  await act(async () => {
    tree = create(createElement(Probe))
  })
  expect(state.frames).toHaveLength(96)
  expect(state.total).toBe(110)

  await act(async () => state.loadMore())
  expect(state.frames).toHaveLength(110)
  expect(state.frames[109].fileName).toBe('s109.dcm')
  expect(api.download.mock.calls[1][1]).toHaveLength(14)
  act(() => tree.unmount())
})
