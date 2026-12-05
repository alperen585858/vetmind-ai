import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { DicomStudyMeta } from '../../shared/types'
import { SeriesExplorer } from './SeriesExplorer'
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string, p?: { name: string }) => `${k}:${p?.name ?? ''}` }) }))

it('removes the explicitly chosen folder file when metadata is ambiguous', async () => {
  const a = new File(['a'], 'same.dcm'), b = new File(['b'], 'same.dcm')
  Object.defineProperty(a, 'webkitRelativePath', { value: 'T1/same.dcm' })
  Object.defineProperty(b, 'webkitRelativePath', { value: 'T2/same.dcm' })
  const onRemoveFile = vi.fn()
  const study = { series: [{ series_instance_uid: 'S', instances: [{ filename: 'same.dcm' }] }] } as DicomStudyMeta
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(SeriesExplorer, { files: [a, b], frames: [], study, onRemoveFile })) })
  const remove = tree.root.findByProps({ 'aria-label': 'dicom.removeSelectedFile:T2/same.dcm' })
  await act(async () => remove.props.onClick())
  expect(onRemoveFile).toHaveBeenCalledExactlyOnceWith(b)
  expect(tree.root.findAllByProps({ 'aria-label': 'same.dcm kaldır' })).toHaveLength(0)
  await act(async () => tree.unmount())
})
