import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCaseFrames } from './useCaseFrames'
import { ApiError } from '../../shared/api/client'
import type { DicomFramePreview } from '../../shared/lib/dicomPreview'

const api = vi.hoisted(() => ({ list: vi.fn(), download: vi.fn(), cache: vi.fn(), readCache: vi.fn(), decode: vi.fn() }))
vi.mock('../../shared/api', () => ({ listCaseDicomFiles: api.list, downloadCaseDicomFiles: api.download }))
vi.mock('../../shared/lib/dicomCaseCache', () => ({ cacheCaseDicomFiles: api.cache, loadCachedCaseDicomFiles: api.readCache }))
vi.mock('../../shared/lib/dicomPreview', async (original) => ({ ...await original<typeof import('../../shared/lib/dicomPreview')>(), buildDicomPreviews: api.decode }))

let tree: ReactTestRenderer
let state: ReturnType<typeof useCaseFrames>
const listing = (n: number) => ({ files: Array.from({ length: n }, (_, index) => ({ index, filename: `${index}.dcm` })) })
const image = (name: string, frameIndex = 0) => ({ fileName: name, frameIndex }) as DicomFramePreview
function Probe({ id }: { id: string }) { state = useCaseFrames(id); return null }
async function open(id = 'A') { await act(async () => { tree = create(createElement(Probe, { id })) }) }
beforeEach(() => {
  vi.resetAllMocks()
  api.list.mockResolvedValue(listing(110))
  api.download.mockImplementation(async (_id, files) => files.map((f: { filename: string }) => new File([], f.filename)))
  api.readCache.mockResolvedValue(null)
  api.cache.mockResolvedValue(undefined)
  api.decode.mockImplementation(async (files: File[]) => files.map((f) => image(f.name)))
})
afterEach(() => act(() => tree?.unmount()))

it('distinguishes an offline listing from a genuinely empty study and retries', async () => {
  api.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(listing(0))
  await open()
  expect(state.error).toBe('offline')
  expect(state.empty).toBe(false)
  expect(state.total).toBeNull()
  await act(async () => state.retry())
  expect(state.error).toBeNull()
  expect(state.empty).toBe(true)
  expect(state.total).toBe(0)
})

it('keeps cached images usable with a visible error, then restores the server listing', async () => {
  api.list.mockRejectedValueOnce(new Error('offline'))
  api.readCache.mockResolvedValueOnce([new File([], 'cached.dcm')])
  await open()
  expect(state.frames).toHaveLength(1)
  expect(state.error).toBe('offline')
  expect(state.total).toBeNull()
  await act(async () => state.retry())
  expect(state.error).toBeNull()
  expect(state.loadedFiles).toBe(96)
  expect(state.total).toBe(110)
})

it('does not display cached images when the API denies access', async () => {
  api.list.mockRejectedValueOnce(new ApiError({ status: 403, message: 'forbidden' }))
  api.readCache.mockResolvedValue([new File([], 'cached.dcm')])
  await open()
  expect(state.frames).toEqual([])
  expect(state.error).toBe('forbidden')
  expect(api.readCache).not.toHaveBeenCalled()
})

it('paginates 110 multi-frame files by index rather than pixel frames', async () => {
  api.decode.mockImplementation(async (files: File[]) => files.flatMap((f) => [image(f.name), image(f.name, 1)]))
  await open()
  expect(state.frames).toHaveLength(192)
  expect(state.loadedFiles).toBe(96)
  expect(state.total).toBe(110)
  await act(async () => { state.loadMore(); state.loadMore() })
  expect(state.frames).toHaveLength(220)
  expect(state.loadedFiles).toBe(110)
  expect(api.download).toHaveBeenCalledTimes(2)
  const indices = api.download.mock.calls.flatMap((call) => call[1].map((f: { index: number }) => f.index))
  expect(new Set(indices).size).toBe(110)
  await act(async () => state.loadMore())
  expect(api.download).toHaveBeenCalledTimes(2)
})

it('keeps the completed first batch and retries exactly the failed next batch', async () => {
  await open()
  api.download.mockRejectedValueOnce(new Error('second batch failed'))
  await act(async () => state.loadMore())
  expect(state.frames).toHaveLength(96)
  expect(state.loadedFiles).toBe(96)
  expect(state.moreError).toBe(true)
  await act(async () => state.loadMore())
  expect(state.frames).toHaveLength(110)
  expect(state.moreError).toBe(false)
  expect(api.download.mock.calls[1][1]).toEqual(api.download.mock.calls[2][1])
})

it('ignores a late batch from a previous study', async () => {
  await open()
  let resolve!: (files: File[]) => void
  api.download.mockReturnValueOnce(new Promise<File[]>((r) => { resolve = r }))
  await act(async () => state.loadMore())
  const signal = api.download.mock.calls[1][2].signal
  api.list.mockResolvedValueOnce(listing(2))
  await act(async () => tree.update(createElement(Probe, { id: 'B' })))
  expect(signal.aborted).toBe(true)
  await act(async () => resolve([new File([], 'old.dcm')]))
  expect(state.loadedFiles).toBe(2)
  expect(state.frames.map((f) => f.fileName)).toEqual(['0.dcm', '1.dcm'])
})


it('deduplicates server download indices without merging different multi-frame files', async () => {
  const rows = listing(110).files
  api.list.mockResolvedValueOnce({ files: [rows[0], ...rows, rows[109]] })
  await open()
  await act(async () => state.loadMore())
  const downloaded = api.download.mock.calls.flatMap((call) => call[1].map((f: { index: number }) => f.index))
  expect(downloaded).toHaveLength(110)
  expect(new Set(downloaded).size).toBe(110)
  expect(state.total).toBe(110)
  expect(state.loadedFiles).toBe(110)
})

it('merges later batches in anatomical order rather than download-index order', async () => {
  api.decode.mockImplementation(async (files: File[]) => files.map((f) => ({
    ...image(f.name),
    imagePositionPatient: [0, 0, 110 - Number.parseInt(f.name)],
  })))
  await open()
  expect(state.frames[0]?.fileName).toBe('0.dcm')
  await act(async () => state.loadMore())
  expect(state.frames[0]?.fileName).toBe('109.dcm')
  expect(state.frames[state.frames.length - 1]?.fileName).toBe('0.dcm')
})

it('does not advance the cursor after an incomplete page response', async () => {
  await open()
  api.download.mockResolvedValueOnce([new File([], '96.dcm')])
  await act(async () => state.loadMore())
  expect(state.frames).toHaveLength(96)
  expect(state.loadedFiles).toBe(96)
  expect(state.moreError).toBe(true)
  await act(async () => state.loadMore())
  expect(state.loadedFiles).toBe(110)
  expect(api.download.mock.calls[1][1]).toEqual(api.download.mock.calls[2][1])
})

it('hides already loaded images if access is denied while loading another page', async () => {
  await open()
  api.download.mockRejectedValueOnce(new ApiError({ status: 403, message: 'revoked' }))
  await act(async () => state.loadMore())
  expect(state.frames).toEqual([])
  expect(state.loadedFiles).toBe(0)
  expect(state.error).toBe('revoked')
  expect(state.total).toBeNull()
  expect(state.empty).toBe(false)
  await act(async () => state.loadMore())
  expect(api.download).toHaveBeenCalledTimes(2)
})

it('does not substitute outdated cache contents for an authoritative empty listing', async () => {
  api.list.mockResolvedValueOnce(listing(0))
  api.readCache.mockResolvedValueOnce([new File([], 'old.dcm')])
  await open()
  expect(state.empty).toBe(true)
  expect(state.frames).toEqual([])
  expect(api.readCache).not.toHaveBeenCalled()
  expect(api.download).not.toHaveBeenCalled()
})

it('aborts the previous listing and decoding when changing cases', async () => {
  let finish!: (frames: DicomFramePreview[]) => void
  api.decode.mockReturnValueOnce(new Promise<DicomFramePreview[]>((r) => { finish = r }))
  await open()
  const { signal: listSignal } = api.list.mock.calls[0][1]
  const { signal: decodeSignal } = api.decode.mock.calls[0][1]
  expect(listSignal).toBe(decodeSignal)
  api.list.mockResolvedValueOnce(listing(1))
  await act(async () => tree.update(createElement(Probe, { id: 'B' })))
  expect(listSignal.aborted).toBe(true)
  await act(async () => finish([image('aborted.dcm')]))
  expect(state.frames.map((f) => f.fileName)).toEqual(['0.dcm'])
  expect(state.loadedFiles).toBe(1)
})

it('exposes an undecodable first batch as a retryable failure instead of an empty study', async () => {
  api.decode.mockResolvedValueOnce([])
  await open()
  expect(state.error).toBe('DICOM files could not be decoded')
  expect(state.empty).toBe(false)
  expect(state.frames).toEqual([])
  await act(async () => state.retry())
  expect(state.error).toBeNull()
  expect(state.loadedFiles).toBe(96)
})
