import React from 'react'
import { create, act, type ReactTestRenderer } from 'react-test-renderer'
import { test, expect, vi, beforeEach } from 'vitest'
import type { VetCase } from '../../../shared/types'

const m = vi.hoisted(() => ({ listing: vi.fn(), download: vi.fn(), t: (key: string) => key }))
vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: m.t }) }))
vi.mock('../../../shared/api', () => ({ listCaseDicomFiles: m.listing, downloadCaseDicomFiles: m.download, fetchCaseDicomFiles: vi.fn(), fetchDemoDicomFiles: vi.fn() }))
vi.mock('../../../shared/lib/dicomPreview', () => ({ buildDicomPreviews: async (files: { filename: string }[]) => files.map(f => ({ fileName: f.filename, ok: true })) }))
vi.mock('../../../shared/dicom/DicomViewer', () => ({ DicomViewer: (props: object) => React.createElement('test-viewer', props) }))
import { Imaging } from './DicomTab'
const row = (index: number, series: string) => ({ index, filename: `slice_${index}.dcm`, series_instance_uid: series, series_description: series, instance_number: index, size_bytes: 20, content_kind: 'dicom' })
const viewer = (tree: ReactTestRenderer) => tree.root.findAll(node => node.type as string === 'test-viewer')
const button = (tree: ReactTestRenderer, label: string) => tree.root.findAllByType('button').find(node => node.children[0] === label)!
beforeEach(() => vi.clearAllMocks())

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
  expect(button(tree, 'dicom.loadMore')).toBeUndefined()
  await act(async () => tree.unmount())
})
