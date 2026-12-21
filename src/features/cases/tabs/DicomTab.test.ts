import React from 'react'
import { create, act, type ReactTestRenderer } from 'react-test-renderer'
import { test, expect, vi, beforeEach } from 'vitest'
import { ApiError } from '../../../shared/api/client'
import type { VetCase } from '../../../shared/types'

const m = vi.hoisted(() => ({ listing: vi.fn(), download: vi.fn(), cached: vi.fn(), t: (key: string) => key }))
vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: m.t }) }))
vi.mock('../../../shared/api', () => ({ listCaseDicomFiles: m.listing, downloadCaseDicomFiles: m.download, fetchCaseDicomFiles: vi.fn(), fetchDemoDicomFiles: vi.fn() }))
vi.mock('../../../shared/lib/dicomCaseCache', () => ({ loadCachedCaseDicomFiles: m.cached, cacheCaseDicomFiles: vi.fn() }))
vi.mock('../../../shared/lib/dicomPreview', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../shared/lib/dicomPreview')>(),
  buildDicomPreviews: async (files: { filename?: string; name?: string; instance_number?: number; content_kind?: string }[]) => files.flatMap(f => {
    const preview = { fileName: f.filename ?? f.name, ok: true, instanceNumber: f.instance_number }
    return f.content_kind === 'multi' ? [{ ...preview, frameIndex: 0 }, { ...preview, frameIndex: 1 }] : [preview]
  }),
}))
vi.mock('../../../shared/dicom/DicomViewer', () => ({ DicomViewer: (props: object) => React.createElement('test-viewer', props) }))
import { Imaging } from './DicomTab'
const row = (index: number, series: string) => ({ index, filename: `slice_${index}.dcm`, series_instance_uid: series, series_description: series, instance_number: index, size_bytes: 20, content_kind: 'dicom' })
const viewer = (tree: ReactTestRenderer) => tree.root.findAll(node => node.type as string === 'test-viewer')
const button = (tree: ReactTestRenderer, label: string) => tree.root.findAllByType('button').find(node => node.children[0] === label)!
beforeEach(() => { vi.resetAllMocks(); m.cached.mockResolvedValue(null) })

test('A → failed B → cached A clears the error without downloading A again', async () => {
  m.listing.mockResolvedValue({ files: [row(0, 'A'), row(1, 'B')] })
  m.download.mockImplementation(async (_id, files) => {
    if (files[0].series_instance_uid === 'B') throw new Error('download failed')
    return files
  })
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-a', fromBackend: true } as VetCase })) })
  await act(async () => button(tree, 'B').props.onClick())
  expect(JSON.stringify(tree.toJSON())).toContain('download failed')
  await act(async () => button(tree, 'A').props.onClick())
  expect(viewer(tree)).toHaveLength(1)
  expect(JSON.stringify(tree.toJSON())).not.toContain('download failed')
  expect(m.download).toHaveBeenCalledTimes(2)
  await act(async () => tree.unmount())
})

test('load more reaches slice 100 and disappears after the final batch', async () => {
  m.listing.mockResolvedValue({ files: Array.from({ length: 100 }, (_, i) => row(i, 'A')) })
  m.download.mockImplementation(async (_id, files) => files)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-100', fromBackend: true } as VetCase })) })
  expect(viewer(tree)[0].props.frames).toHaveLength(96)
  await act(async () => button(tree, 'dicom.loadMore').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(100)
  expect(viewer(tree)[0].props.frames[99].fileName).toBe('slice_99.dcm')
  expect(m.download.mock.calls.map(call => call[1].length)).toEqual([96, 4])
  expect(button(tree, 'dicom.loadMore')).toBeUndefined()
  await act(async () => tree.unmount())
})


test('a failed next batch preserves loaded frames and retries only missing files', async () => {
  m.listing.mockResolvedValue({ files: Array.from({ length: 100 }, (_, i) => row(i, 'A')) })
  m.download.mockImplementationOnce(async (_id, files) => files)
    .mockRejectedValueOnce(new Error('next batch down'))
    .mockImplementationOnce(async (_id, files) => files)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-more', fromBackend: true } as VetCase })) })
  await act(async () => button(tree, 'dicom.loadMore').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(96)
  expect(JSON.stringify(tree.toJSON())).toContain('next batch down')
  await act(async () => button(tree, 'common.retry').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(100)
  expect(m.download.mock.calls.map(call => call[1].length)).toEqual([96, 4, 4])
  expect(JSON.stringify(tree.toJSON())).not.toContain('next batch down')
  await act(async () => tree.unmount())
})

test('cache restores the complete decoded prefix when switching series', async () => {
  m.listing.mockResolvedValue({ files: [...Array.from({ length: 100 }, (_, i) => row(i, 'A')), row(100, 'B')] })
  m.download.mockImplementation(async (_id, files) => files)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-switch', fromBackend: true } as VetCase })) })
  await act(async () => button(tree, 'dicom.loadMore').props.onClick())
  await act(async () => button(tree, 'B').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(1)
  await act(async () => button(tree, 'A').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(100)
  expect(m.download.mock.calls.map(call => call[1].length)).toEqual([96, 4, 1])
  await act(async () => tree.unmount())
})

test('multi-frame files and duplicate listing indices do not distort file progress', async () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ ...row(i, 'A'), content_kind: 'multi' }))
  m.listing.mockResolvedValue({ files: [files[0], ...files, files[99]] })
  m.download.mockImplementation(async (_id, listed) => listed)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-multiframe', fromBackend: true } as VetCase })) })
  expect(viewer(tree)[0].props.frames).toHaveLength(192)
  await act(async () => button(tree, 'dicom.loadMore').props.onClick())
  expect(viewer(tree)[0].props.frames).toHaveLength(200)
  expect(m.download.mock.calls.map(call => call[1].length)).toEqual([96, 4])
  expect(button(tree, 'dicom.loadMore')).toBeUndefined()
  await act(async () => tree.unmount())
})

test.each([401, 403, 404])('does not display cached images on denied listing HTTP %s', async status => {
  m.listing.mockRejectedValue(new ApiError({ status, message: 'not accessible' }))
  m.cached.mockResolvedValue([new File(['synthetic'], 'cached.dcm')])
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-denied', fromBackend: true } as VetCase })) })
  expect(viewer(tree)).toHaveLength(0)
  expect(m.cached).not.toHaveBeenCalled()
  expect(JSON.stringify(tree.toJSON())).toContain('not accessible')
  await act(async () => tree.unmount())
})

test('an empty list is authoritative even if the browser has a cached study', async () => {
  m.listing.mockResolvedValue({ files: [] })
  m.download.mockResolvedValue([])
  m.cached.mockResolvedValue([new File(['synthetic'], 'cache.dcm')])
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-empty', fromBackend: true } as VetCase })) })
  expect(viewer(tree)).toHaveLength(0)
  expect(m.cached).not.toHaveBeenCalled()
  expect(m.download).not.toHaveBeenCalled()
  expect(JSON.stringify(tree.toJSON())).toContain('cases.detail.dicomNotShownYet')
  await act(async () => tree.unmount())
})

test('transient listing failure labels fallback and retry restores online study', async () => {
  m.listing.mockRejectedValueOnce(new ApiError({ status: 503, message: 'temporarily offline' }))
    .mockResolvedValueOnce({ files: [row(0, 'A')] })
  m.cached.mockResolvedValue([new File(['synthetic'], 'cache.dcm')])
  m.download.mockImplementation(async (_id, files) => files)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-retry', fromBackend: true } as VetCase })) })
  expect(viewer(tree)[0].props.frames[0].fileName).toBe('cache.dcm')
  expect(JSON.stringify(tree.toJSON())).toContain('cases.detail.cachedFallback')
  await act(async () => button(tree, 'common.retry').props.onClick())
  expect(viewer(tree)[0].props.frames[0].fileName).toBe('slice_0.dcm')
  expect(JSON.stringify(tree.toJSON())).not.toContain('cases.detail.cachedFallback')
  await act(async () => tree.unmount())
})

test('authorization refusal on a later batch removes already loaded images', async () => {
  m.listing.mockResolvedValue({ files: Array.from({ length: 100 }, (_, i) => row(i, 'A')) })
  m.download.mockImplementationOnce(async (_id, files) => files)
    .mockRejectedValueOnce(new ApiError({ status: 403, message: 'denied' }))
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-denied-more', fromBackend: true } as VetCase })) })
  await act(async () => button(tree, 'dicom.loadMore').props.onClick())
  expect(viewer(tree)).toHaveLength(0)
  expect(JSON.stringify(tree.toJSON())).toContain('denied')
  await act(async () => tree.unmount())
})

test('a late response cannot replace the next case or series', async () => {
  let resolve!: (rows: ReturnType<typeof row>[]) => void
  m.listing.mockResolvedValueOnce({ files: [row(0, 'A')] })
    .mockResolvedValueOnce({ files: [row(10, 'B')] })
  m.download.mockReturnValueOnce(new Promise(r => { resolve = r }))
    .mockImplementationOnce(async (_id, files) => files)
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(Imaging, { c: { id: 'case-old', fromBackend: true } as VetCase })) })
  const signal = m.download.mock.calls[0][2].signal
  await act(async () => tree.update(React.createElement(Imaging, { c: { id: 'case-new', fromBackend: true } as VetCase })))
  expect(signal.aborted).toBe(true)
  await act(async () => resolve([row(0, 'A')]))
  expect(viewer(tree)[0].props.frames.map((f: { fileName: string }) => f.fileName)).toEqual(['slice_10.dcm'])
  await act(async () => tree.unmount())
})
