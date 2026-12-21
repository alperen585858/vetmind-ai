import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import NewCase from './NewCase'
import { StepIndicator } from '../../shared/ui/StepIndicator'

const state = vi.hoisted(() => ({ patientStep: null as any, intake: null as any, upload: vi.fn(), handoff: vi.fn(), pushToast: vi.fn() }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ addCase: vi.fn(), pushToast: state.pushToast, updateCase: vi.fn(), user: { name: 'Test Vet' } }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('../../shared/lib/analyzeHandoff', () => ({ setAnalyzeHandoff: state.handoff }))
vi.mock('./newCase/PatientStep', () => ({ PatientStep: (props: unknown) => { state.patientStep = props; return null } }))
vi.mock('./newCase/UploadStep', () => ({ UploadStep: (props: { dicom: unknown }) => props.dicom, DemoQuickFill: () => null }))
vi.mock('./newCase/DicomIntake', () => ({ DicomIntake: (props: unknown) => { state.intake = props; return null } }))
vi.mock('../../shared/hooks/useDicomViewerState', () => ({ useDicomViewerState: () => ({ frames: [], framesLoading: false, headers: [], headerFrames: [], resetSelection: vi.fn() }) }))
vi.mock('../../shared/api', () => ({ uploadDicomFiles: state.upload, createPatient: async () => ({ patient_id: 'p1' }), toBackendSpecies: () => 'canine' }))

function part10(name: string): File {
  const bytes = new Uint8Array(200)
  bytes.set([0x44, 0x49, 0x43, 0x4d], 128)
  return new File([bytes], name)
}

const reply = (region: string, modality = 'MR') => ({
  ingest_id: 'ingest-1', blocked: false, issues: [],
  classification: { suggested_modality: modality, suggested_anatomical_region: region, confidence: 'low', needs_confirmation: true, rationale: [] },
})

async function openSummary(region: string, modality?: string) {
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  const goTo = (step: number) => act(async () => tree.root.findByType(StepIndicator).props.onSelect(step))
  await act(async () => state.patientStep.setField('name', 'Fındık'))
  await goTo(3)
  await act(async () => state.intake.setImagingConsent(true))
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  state.upload.mockResolvedValueOnce(reply(region, modality))
  await act(async () => { state.intake.onPreviewMetadata() })
  await goTo(4)
  const submit = () => tree.root.findAllByType('button').find((b) => b.children.includes('cases.submitAnalyze'))!
  const shows = (text: string) => JSON.stringify(tree.toJSON()).includes(text)
  const regionSelect = () => tree.root.findAllByType('select').find((s) => s.findAllByType('option').some((o) => o.props.value === 'CERVICAL'))
  const modalitySelect = () => tree.root.findAllByType('select').find((s) => s.findAllByType('option').some((o) => o.props.value === 'CT'))
  return { tree, goTo, submit, shows, regionSelect, modalitySelect }
}

beforeEach(() => { state.upload.mockReset(); state.handoff.mockReset(); state.pushToast.mockReset() })

it.each(['OTHER', 'UNKNOWN'])('asks for the region and holds the analysis when DICOM says %s', async (region) => {
  const { tree, submit, shows, regionSelect } = await openSummary(region)
  expect(shows('newCase.regionRequired')).toBe(true)
  expect(submit().props.disabled).toBe(true)
  // Nothing is chosen for the vet, and the unusable suggestion cannot be accepted.
  expect(regionSelect()!.props.value).toBe('')
  expect(shows('newCase.acceptSuggestion')).toBe(false)

  await act(async () => regionSelect()!.props.onChange({ target: { value: 'CERVICAL' } }))
  expect(shows('newCase.regionRequired')).toBe(false)
  expect(submit().props.disabled).toBe(false)
  await act(async () => submit().props.onClick())
  expect(state.handoff).toHaveBeenCalledWith(expect.objectContaining({ acceptSuggestion: false, overrideRegion: 'CERVICAL' }))
  await act(async () => tree.unmount())
})

it('sending without a preview opens the suggestion first and asks for the region (no upload-then-fail)', async () => {
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  const goTo = (step: number) => act(async () => tree.root.findByType(StepIndicator).props.onSelect(step))
  await act(async () => state.patientStep.setField('name', 'Fındık'))
  await goTo(3)
  await act(async () => state.intake.setImagingConsent(true))
  await act(async () => state.intake.onAddFiles([part10('a.dcm')]))
  await goTo(4)
  const submit = () => tree.root.findAllByType('button').find((b) => b.children.includes('cases.submitAnalyze'))!
  const shows = (text: string) => JSON.stringify(tree.toJSON()).includes(text)
  const regionSelect = () => tree.root.findAllByType('select').find((s) => s.findAllByType('option').some((o) => o.props.value === 'CERVICAL'))

  state.upload.mockResolvedValueOnce(reply('UNKNOWN'))
  await act(async () => submit().props.onClick())
  expect(state.upload).toHaveBeenCalledTimes(1)
  expect(state.handoff).not.toHaveBeenCalled()
  expect(shows('newCase.regionRequired')).toBe(true)

  await act(async () => regionSelect()!.props.onChange({ target: { value: 'CERVICAL' } }))
  await act(async () => submit().props.onClick())
  expect(state.upload).toHaveBeenCalledTimes(1)
  expect(state.handoff).toHaveBeenCalledWith(expect.objectContaining({ acceptSuggestion: false, overrideRegion: 'CERVICAL', ingestId: 'ingest-1' }))
  await act(async () => tree.unmount())
})

it('asks for the modality too, instead of sending MR for it', async () => {
  const { tree, submit, shows, regionSelect, modalitySelect } = await openSummary('OTHER', 'OTHER')
  expect(modalitySelect()!.props.value).toBe('')
  await act(async () => regionSelect()!.props.onChange({ target: { value: 'BRAIN' } }))
  expect(shows('newCase.modalityRequired')).toBe(true)
  expect(submit().props.disabled).toBe(true)
  await act(async () => modalitySelect()!.props.onChange({ target: { value: 'CT' } }))
  await act(async () => submit().props.onClick())
  expect(state.handoff).toHaveBeenCalledWith(expect.objectContaining({ acceptSuggestion: false, overrideModality: 'CT', overrideRegion: 'BRAIN' }))
  await act(async () => tree.unmount())
})

it('keeps a known region accepted, as before', async () => {
  const { tree, submit, shows } = await openSummary('BRAIN')
  expect(shows('newCase.regionRequired')).toBe(false)
  await act(async () => submit().props.onClick())
  expect(state.handoff).toHaveBeenCalledWith(expect.objectContaining({ acceptSuggestion: true }))
  await act(async () => tree.unmount())
})

it('does not carry a region chosen for other images to a new selection', async () => {
  const { tree, goTo, submit, regionSelect } = await openSummary('OTHER')
  await act(async () => regionSelect()!.props.onChange({ target: { value: 'CERVICAL' } }))
  await goTo(3)
  await act(async () => state.intake.onAddFiles([part10('b.dcm')]))
  await goTo(4)
  // The new images get their own suggestion before anything is sent; CERVICAL is not kept.
  state.upload.mockResolvedValueOnce({ ...reply('BRAIN'), ingest_id: 'ingest-2' })
  await act(async () => submit().props.onClick())
  expect(state.handoff).not.toHaveBeenCalled()
  await act(async () => submit().props.onClick())
  expect(state.handoff).toHaveBeenCalledWith(expect.objectContaining({ acceptSuggestion: true, ingestId: 'ingest-2' }))
  await act(async () => tree.unmount())
})
