import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import NewCase from './NewCase'
import { StepIndicator } from '../../shared/ui/StepIndicator'

const state = vi.hoisted(() => ({ patientStep: null as any, intake: null as any, summary: null as any, headersLoading: false, upload: vi.fn(), pushToast: vi.fn(), headers: [] as { patientName?: string; patientSpecies?: string; patientBreed?: string }[] }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ addCase: vi.fn(), pushToast: state.pushToast, updateCase: vi.fn(), user: { name: 'Test Vet' } }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('./newCase/PatientStep', () => ({ PatientStep: (props: unknown) => { state.patientStep = props; return null } }))
vi.mock('./newCase/SummaryStep', () => ({ SummaryStep: (props: unknown) => { state.summary = props; return null } }))
vi.mock('./newCase/UploadStep', () => ({ UploadStep: (props: { dicom: unknown }) => props.dicom, DemoQuickFill: () => null }))
vi.mock('./newCase/DicomIntake', () => ({ DicomIntake: (props: unknown) => { state.intake = props; return null } }))
vi.mock('../../shared/hooks/useDicomViewerState', () => ({ useDicomViewerState: () => ({ frames: [], framesLoading: false, headers: state.headers, headersLoading: state.headersLoading, headerFrames: [], resetSelection: vi.fn() }) }))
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

beforeEach(() => { state.upload.mockReset(); state.pushToast.mockReset(); state.headers = []; state.headersLoading = false })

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

it('retires old folder checks without unlocking a newer selection', async () => {
  const tree = await openDicomStep()
  const old = deferred<File[]>()
  const next = deferred<File[]>()
  await act(async () => { void state.intake.onAddFiles(old.promise) })
  expect(state.intake.submitting).toBe(true)
  await act(async () => state.intake.onClearAll())
  expect(state.intake.submitting).toBe(false)
  await act(async () => { void state.intake.onAddFiles(next.promise) })
  await act(async () => old.resolve([part10('old.dcm')]))
  expect(state.intake.submitting).toBe(true)
  expect(state.intake.dicomFiles).toHaveLength(0)
  await act(async () => next.resolve([part10('new.dcm')]))
  expect(state.intake.submitting).toBe(false)
  expect(state.intake.dicomFiles[0].name).toBe('new.dcm')
  await act(async () => tree.unmount())
})

it('clears the addition summary when the last file is removed', async () => {
  const tree = await openDicomStep()
  const file = part10('last.dcm')
  await act(async () => state.intake.onAddFiles([file]))
  expect(state.intake.selectionSummary.added).toBe(1)
  await act(async () => state.intake.onRemoveFile(file))
  expect(state.intake.selectionSummary).toBeNull()
  await act(async () => tree.unmount())
})

it('uses the actual remaining space when a smaller slice follows oversized additions', async () => {
  const tree = await openDicomStep()
  const sized = (name: string, mib: number) => {
    const file = part10(name)
    Object.defineProperty(file, 'size', { value: mib * 1024 * 1024 })
    return file
  }
  const existing = Array.from({ length: 7 }, (_, i) => sized(`old${i}.dcm`, 64))
  const batch = Array.from({ length: 8 }, (_, i) => sized(`big${i}.dcm`, 64))
  const last = sized('small.dcm', 32)
  await act(async () => state.intake.onAddFiles([...existing, sized('half.dcm', 32)]))
  await act(async () => state.intake.onAddFiles([...batch, last]))
  expect(state.intake.dicomFiles.at(-1)).toBe(last)
  expect(state.intake.selectionSummary).toMatchObject({ added: 1, skipped: 8 })
  await act(async () => tree.unmount())
})

it('merges concurrent selections without losing a slice or counting a duplicate twice', async () => {
  const tree = await openDicomStep()
  const common = part10('common.dcm')
  await act(async () => {
    await Promise.all([
      state.intake.onAddFiles([common, part10('first.dcm')]),
      state.intake.onAddFiles([common, part10('second.dcm')]),
    ])
  })
  expect(state.intake.dicomFiles.map((f: File) => f.name).sort()).toEqual(['common.dcm', 'first.dcm', 'second.dcm'])
  expect(state.intake.selectionSummary).toMatchObject({ added: 1, skipped: 1 })
  expect(state.intake.submitting).toBe(false)
  await act(async () => tree.unmount())
})


it('retracts stale automatic fields on the upload step and fills from the new headers on return', async () => {
  state.headers = [{ patientName: 'PAMUK', patientSpecies: 'Feline', patientBreed: 'Van' }]
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  expect(state.patientStep.patient).toMatchObject({ name: 'Pamuk', species: 'Kedi', breed: 'Van' })
  await act(async () => state.patientStep.setField('breed', 'Manual breed'))
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(3))
  state.headers = []
  await act(async () => state.intake.onClearAll())
  expect(state.intake.patientName).toBe('')
  state.headers = [{ patientName: 'FINDIK', patientSpecies: 'Canine', patientBreed: 'Other' }]
  await act(async () => state.intake.onAddFiles([part10('new.dcm')]))
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(0))
  expect(state.patientStep.patient).toMatchObject({ name: 'Findik', species: 'Köpek', breed: 'Manual breed' })
  await act(async () => tree.unmount())
})


it('blocks submission after automatic patient identity has been retracted', async () => {
  state.headers = [{ patientName: 'PAMUK', patientSpecies: 'Feline' }]
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  expect(state.patientStep.patient.name).toBe('Pamuk')
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(3))
  state.headers = []
  await act(async () => state.intake.onClearAll())
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(4))
  expect(state.summary.patientStepReady).toBe(false)
  await act(async () => state.summary.onSubmit())
  expect(tree.root.findByType(StepIndicator).props.current).toBe(0)
  expect(state.upload).not.toHaveBeenCalled()
  await act(async () => tree.unmount())
})

it('does not submit while replacement DICOM headers are still being read', async () => {
  const tree = await openDicomStep()
  state.headersLoading = true
  await act(async () => state.intake.onAddFiles([part10('replacement.dcm')]))
  await act(async () => tree.root.findByType(StepIndicator).props.onSelect(4))
  expect(state.summary.submitting).toBe(true)
  await act(async () => state.summary.onSubmit())
  expect(state.upload).not.toHaveBeenCalled()
  expect(tree.root.findByType(StepIndicator).props.current).toBe(4)
  state.headersLoading = false
  await act(async () => tree.update(createElement(NewCase)))
  expect(state.summary.submitting).toBe(false)
  await act(async () => tree.unmount())
})
