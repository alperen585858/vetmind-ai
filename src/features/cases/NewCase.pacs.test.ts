import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import NewCase from './NewCase'
import { pacsIngestionToPreview, pacsSpecies } from '../../shared/lib/pacsStudy'
import type { DicomIngestionRecord } from '../../shared/types'

const state = vi.hoisted(() => ({ patientStep: null as any, intake: null as any, get: vi.fn(), pushToast: vi.fn() }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ addCase: vi.fn(), pushToast: state.pushToast, updateCase: vi.fn(), user: { name: 'Test Vet' } }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('./newCase/PatientStep', () => ({ PatientStep: (props: unknown) => { state.patientStep = props; return null } }))
vi.mock('./newCase/UploadStep', () => ({ UploadStep: (props: { dicom: unknown }) => props.dicom, DemoQuickFill: () => null }))
vi.mock('./newCase/DicomIntake', () => ({ DicomIntake: (props: unknown) => { state.intake = props; return null } }))
vi.mock('../../shared/hooks/useDicomViewerState', () => ({ useDicomViewerState: () => ({ frames: [], framesLoading: false, headers: [], headerFrames: [], resetSelection: vi.fn() }) }))
vi.mock('../../shared/api', () => ({ getDicomIngestion: state.get, toBackendSpecies: () => 'canine' }))

const record: DicomIngestionRecord = {
  ingest_id: 'ing-pacs-1',
  created_at: '2026-12-07T10:00:00Z',
  patient_name: 'Pax',
  species: 'feline',
  breed: 'Tekir',
  study: null,
  issues: [],
  classification: {
    suggested_modality: 'CT',
    suggested_anatomical_region: 'THORAX',
    confidence: 'high',
    needs_confirmation: false,
    rationale: [],
    source_tags: {},
    note: '',
  },
  accepted: false,
  blocked: false,
  quarantined_files: [],
  source: 'pacs',
}

afterEach(() => vi.unstubAllGlobals())

it('maps PACS species and records to the form', () => {
  expect(pacsSpecies('canine')).toBe('Köpek')
  expect(pacsSpecies('feline')).toBe('Kedi')
  expect(pacsSpecies('other')).toBe('Diğer')
  const preview = pacsIngestionToPreview(record)
  expect(preview.ingest_id).toBe('ing-pacs-1')
  expect(preview.classification?.suggested_modality).toBe('CT')
  expect(preview.quarantined_file_count).toBe(0)
})

it('opens a PACS study from ?pacs= with the animal and images filled in', async () => {
  vi.stubGlobal('window', { location: { search: '?pacs=ing-pacs-1' } })
  state.get.mockResolvedValueOnce(record)
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  expect(state.get).toHaveBeenCalledWith('ing-pacs-1')
  expect(state.patientStep.patient).toMatchObject({ name: 'Pax', species: 'Kedi', breed: 'Tekir' })
  expect(state.pushToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'pacs.openedTitle' }))
  await act(async () => tree.unmount())
})
