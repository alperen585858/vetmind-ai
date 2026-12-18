import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import NewCase from './NewCase'
import { StepIndicator } from '../../shared/ui/StepIndicator'

const state = vi.hoisted(() => ({ patientStep: null as any, intake: null as any, upload: vi.fn(), pushToast: vi.fn() }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ addCase: vi.fn(), pushToast: state.pushToast, updateCase: vi.fn(), user: { name: 'Test Vet' } }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('./newCase/PatientStep', () => ({ PatientStep: (props: unknown) => { state.patientStep = props; return null } }))
vi.mock('./newCase/UploadStep', () => ({ UploadStep: (props: { dicom: unknown }) => props.dicom, DemoQuickFill: () => null }))
vi.mock('./newCase/DicomIntake', () => ({ DicomIntake: (props: unknown) => { state.intake = props; return null } }))
vi.mock('../../shared/hooks/useDicomViewerState', () => ({ useDicomViewerState: () => ({ frames: [], framesLoading: false, headers: [], headerFrames: [], resetSelection: vi.fn() }) }))
vi.mock('../../shared/api', () => ({ uploadDicomFiles: state.upload, toBackendSpecies: () => 'canine' }))

function part10(name: string): File {
  const bytes = new Uint8Array(200)
  bytes.set([0x44, 0x49, 0x43, 0x4d], 128)
  return new File([bytes], name)
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const reply = (id: string) => ({ ingest_id: id, blocked: false, issues: [], classification: null })

async function openDicomStep() {
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  await act(async () => state.patientStep.setField('name', 'Fındık'))
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(3))
  return tree
}

beforeEach(() => { state.upload.mockReset(); state.pushToast.mockReset() })

it('discards a metadata preview that returns after files were added', async () => {
  const tree = await openDicomStep()
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  const pending = deferred<ReturnType<typeof reply>>()
  state.upload.mockReturnValueOnce(pending.promise)
  await act(async () => { state.intake.onPreviewMetadata() })
  expect(state.upload.mock.calls[0]![0].files.map((f: File) => f.name)).toEqual(['a.dcm'])
  await act(async () => state.intake.onAddFiles([part10('b.dcm')]))
  await act(async () => pending.resolve(reply('old-ingest')))
  // The case must not be submitted with an ingest that lacks b.dcm.
  expect(state.intake.dicomPreview).toBeNull()
  expect(state.intake.submitting).toBe(false)
  expect(state.pushToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'newCase.previewStale' }))
  await act(async () => tree.unmount())
})

it('discards a late preview after the selection is cleared', async () => {
  const tree = await openDicomStep()
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  const pending = deferred<ReturnType<typeof reply>>()
  state.upload.mockReturnValueOnce(pending.promise)
  await act(async () => { state.intake.onPreviewMetadata() })
  await act(async () => state.intake.onClearAll())
  await act(async () => pending.resolve(reply('old-ingest')))
  expect(state.intake.dicomPreview).toBeNull()
  await act(async () => tree.unmount())
})

it('keeps the preview when the selection is unchanged', async () => {
  const tree = await openDicomStep()
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  state.upload.mockResolvedValueOnce(reply('current-ingest'))
  await act(async () => { state.intake.onPreviewMetadata() })
  expect(state.intake.dicomPreview?.ingest_id).toBe('current-ingest')
  expect(state.pushToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'newCase.previewStale' }))
  await act(async () => tree.unmount())
})

it('preserves a completed preview on a duplicate or rejected-only addition', async () => {
  const tree = await openDicomStep()
  const first = part10('first.dcm')
  await act(async () => state.intake.onAddFiles([first]))
  state.upload.mockResolvedValueOnce(reply('keep'))
  await act(async () => { state.intake.onPreviewMetadata() })
  for (const file of [first, new File(['bad'], 'bad.dcm')]) {
    await act(async () => state.intake.onAddFiles([file]))
    expect(state.intake.dicomPreview?.ingest_id).toBe('keep')
    expect(state.intake.selectionSummary.skipped).toBe(1)
  }
  await act(async () => tree.unmount())
})

it('does not discard a running preview when a folder contains no new files', async () => {
  const tree = await openDicomStep()
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  const pending = deferred<ReturnType<typeof reply>>()
  state.upload.mockReturnValueOnce(pending.promise)
  await act(async () => { state.intake.onPreviewMetadata() })
  await act(async () => state.intake.onAddFiles(Promise.resolve([])))
  await act(async () => pending.resolve(reply('keep-running')))
  expect(state.intake.dicomPreview?.ingest_id).toBe('keep-running')
  await act(async () => tree.unmount())
})
