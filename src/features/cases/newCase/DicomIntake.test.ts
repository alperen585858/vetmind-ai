import { createElement, type ComponentProps } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { DicomIntake } from './DicomIntake'
import { checkPatientMatch } from '../../../shared/lib/dicomPatientCheck'
import { MAX_DICOM_FILE_BYTES, validateDicomSelectionAsync } from '../../../shared/lib/dicomFolder'
import { summarizeSelection } from '../../../shared/lib/dicomIntakeSummary'

vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key }) }))
vi.mock('../../../shared/dicom/DicomViewer', () => ({ DicomViewer: () => null }))

function props(): ComponentProps<typeof DicomIntake> {
  return {
    species: 'Köpek', dicomFiles: [], dicomPreview: null, submitting: false,
    imagingConsent: false, setImagingConsent: vi.fn(), onAddFiles: vi.fn(), onRemoveFile: vi.fn(),
    onClearAll: vi.fn(), onPreviewMetadata: vi.fn(), uploadPct: null, selectionSummary: null,
    patientCheck: checkPatientMatch({ name: 'Fındık', species: 'Köpek' }, []), patientName: 'Fındık', onEditPatient: vi.fn(),
    viewer: { frames: [], framesLoading: false, headers: [], headersLoading: false, headerFrames: [], loadedCount: 0,
      totalFiles: 0, loadMore: vi.fn(), activeSeriesKey: null, activeSopUid: null, focusSopUid: null,
      focusRequestId: 0, onActiveFrameChange: vi.fn(), selectInstance: vi.fn(), resetSelection: vi.fn() },
  }
}

describe('DICOM selection feedback', () => {
  it('shows the reason and filename immediately when no file is accepted', async () => {
    const p = props()
    p.selectionSummary = summarizeSelection(0, [{ name: 'wrong.txt', reason: 'not_dicom' }])
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    expect(tree.root.findAllByProps({ 'data-testid': 'dicom-selection-summary' })).toHaveLength(1)
    const text = JSON.stringify(tree.toJSON())
    expect(text).toContain('newCase.skipReason.not_dicom')
    expect(text).toContain('wrong.txt')
    expect(text).toContain('newCase.selectionNothingAdded')
    expect(tree.root.findAllByProps({ 'aria-expanded': true })).toHaveLength(1)
    await act(async () => tree.unmount())
  })

  it('does not show a result before a selection occurs', async () => {
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, props())) })
    expect(tree.root.findAllByProps({ 'data-testid': 'dicom-selection-summary' })).toHaveLength(0)
    await act(async () => tree.unmount())
  })

  it('reopens explanations for a new rejected-only selection after manual collapse', async () => {
    const p = props()
    p.selectionSummary = summarizeSelection(0, [{ name: 'first.txt', reason: 'not_dicom' }])
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    await act(async () => tree.root.findByProps({ 'aria-expanded': true }).props.onClick())
    expect(JSON.stringify(tree.toJSON())).not.toContain('first.txt')
    p.selectionSummary = summarizeSelection(0, [{ name: 'second.dcm', reason: 'empty' }])
    await act(async () => tree.update(createElement(DicomIntake, p)))
    expect(JSON.stringify(tree.toJSON())).toContain('second.dcm')
    expect(JSON.stringify(tree.toJSON())).toContain('newCase.skipReason.empty')
    await act(async () => tree.unmount())
  })
})


it.each(['not_dicom', 'empty', 'oversized_file'] as const)('renders actual validator output for %s with zero accepted files', async (reason) => {
  const file = new File([reason === 'empty' ? '' : 'bad bytes'], 'unreadable.dcm')
  if (reason === 'oversized_file') Object.defineProperty(file, 'size', { value: MAX_DICOM_FILE_BYTES + 1 })
  const result = await validateDicomSelectionAsync([file])
  expect(result.accepted).toHaveLength(0)
  expect(result.rejected.some((item) => item.reason === reason)).toBe(true)
  const p = props()
  p.selectionSummary = summarizeSelection(0, result.rejected)
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(DicomIntake, p)) })
  expect(JSON.stringify(tree.toJSON())).toContain(`newCase.skipReason.${reason}`)
  expect(JSON.stringify(tree.toJSON())).toContain('unreadable.dcm')
  await act(async () => tree.unmount())
})

it('keeps a rejected-only explanation visible when previously accepted files remain', async () => {
  const p = props()
  p.dicomFiles = [new File(['bytes'], 'keep.dcm')]
  p.selectionSummary = summarizeSelection(0, [{ name: 'rejected.txt', reason: 'not_dicom' }])
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(DicomIntake, p)) })
  expect(JSON.stringify(tree.toJSON())).toContain('rejected.txt')
  expect(p.dicomFiles[0]!.name).toBe('keep.dcm')
  await act(async () => tree.unmount())
})

it('keeps mixed-success details collapsible and removes the result on clear', async () => {
  const p = props()
  p.dicomFiles = [new File(['bytes'], 'accepted.dcm')]
  p.selectionSummary = summarizeSelection(1, [{ name: 'rejected.txt', reason: 'not_dicom' }])
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(DicomIntake, p)) })
  const result = tree.root.findByProps({ 'data-testid': 'dicom-selection-summary' })
  const toggle = result.findByType('button')
  expect(toggle.props['aria-expanded']).toBe(false)
  await act(async () => toggle.props.onClick())
  expect(JSON.stringify(tree.toJSON())).toContain('rejected.txt')
  await act(async () => tree.update(createElement(DicomIntake, { ...p, dicomFiles: [], selectionSummary: null })))
  expect(tree.root.findAllByProps({ 'data-testid': 'dicom-selection-summary' })).toHaveLength(0)
  await act(async () => tree.unmount())
})

describe('DICOM patient check notice', () => {
  it('explains a study that mixes dog and cat images', async () => {
    const p = props()
    p.patientCheck = checkPatientMatch({ name: 'Fındık', species: 'Köpek' }, [{ patientSpecies: 'Canine' }, { patientSpecies: 'Feline' }])
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    expect(tree.root.findAllByProps({ 'data-testid': 'dicom-patient-check' })).toHaveLength(1)
    expect(JSON.stringify(tree.toJSON())).toContain('newCase.patientCheck.mixedSpecies')
    await act(async () => tree.unmount())
  })
})

describe('DICOM drop zone', () => {
  it('reads dropped folders instead of the empty plain file list', async () => {
    const p = props()
    const file = new File([new Uint8Array(200)], 'IM1.dcm')
    const entry = { isFile: true, isDirectory: false, name: 'IM1.dcm', fullPath: '/S/T1/IM1.dcm', file: (ok: (f: File) => void) => ok(file) }
    const folder = { isFile: false, isDirectory: true, name: 'S', fullPath: '/S', createReader: () => {
      const batches = [[entry], []]
      return { readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift() ?? []) }
    } }
    const dataTransfer = { files: [], items: [{ kind: 'file', webkitGetAsEntry: () => folder, getAsFile: () => null }] }
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(DicomIntake, p)) })
    const zone = tree.root.find((n) => typeof n.props.onDrop === 'function')
    await act(async () => zone.props.onDrop({ preventDefault: vi.fn(), dataTransfer }))
    const onAddFiles = p.onAddFiles as ReturnType<typeof vi.fn>
    expect(onAddFiles).toHaveBeenCalledTimes(1)
    const files = await onAddFiles.mock.calls[0]![0]
    expect(files).toEqual([file])
    expect(files[0].webkitRelativePath).toBe('S/T1/IM1.dcm')
    await act(async () => tree.unmount())
  })
})

it('resets both native pickers after handing off the selection', async () => {
  const p = props()
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(DicomIntake, p)) })
  const pickers = tree.root.findAllByProps({ type: 'file' })
  expect(pickers).toHaveLength(2)
  for (const picker of pickers) {
    const target = { files: [new File(['data'], 'scan.dcm')], value: 'scan.dcm' }
    picker.props.onChange({ target })
    expect(p.onAddFiles).toHaveBeenCalledWith(target.files)
    expect(target.value).toBe('')
  }
  await act(async () => tree.unmount())
})

it('opens the file picker with Enter or Space and leaves Tab alone', async () => {
  const click = vi.fn()
  const preventDefault = vi.fn()
  let tree!: ReturnType<typeof create>
  await act(async () => {
    tree = create(createElement(DicomIntake, props()), {
      createNodeMock: node => node.type === 'input' ? { click } : null,
    })
  })
  const zone = tree.root.findByProps({ role: 'button', 'aria-label': 'dicom.dropHint' })
  expect(zone.props.tabIndex).toBe(0)
  for (const key of ['Enter', ' ', 'Tab']) zone.props.onKeyDown({ key, preventDefault })
  expect(click).toHaveBeenCalledTimes(2)
  expect(preventDefault).toHaveBeenCalledTimes(2)
  await act(async () => tree.unmount())
})
