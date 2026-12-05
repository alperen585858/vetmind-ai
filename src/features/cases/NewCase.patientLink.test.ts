import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import NewCase from './NewCase'
import { PatientLinkNotice } from './newCase/PatientLinkNotice'
import { StepIndicator } from '../../shared/ui/StepIndicator'
import type { BackendPatient, Patient } from '../../shared/types'
const state = vi.hoisted(() => ({ patientStep: null as any, summary: null as any, createPatient: vi.fn(), analyze: vi.fn(), updatePatient: vi.fn(), navigate: vi.fn() }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => state.navigate }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ addCase: vi.fn(), pushToast: vi.fn(), updateCase: vi.fn(), user: { name: 'Test Vet' } }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('./newCase/PatientStep', () => ({ PatientStep: (props: unknown) => { state.patientStep = props; return null } }))
vi.mock('./newCase/SummaryStep', () => ({ SummaryStep: (props: unknown) => { state.summary = props; return null } }))
vi.mock('../../shared/api', () => ({ createPatient: state.createPatient, createAndAnalyzeCase: state.analyze,
  updatePatient: state.updatePatient, toBackendSpecies: (s: string) => s === 'Köpek' ? 'canine' : s === 'Kedi' ? 'feline' : 'other' }))
const record = { patient_id: 'existing', name: 'Fındık', species: 'canine' } as BackendPatient
beforeEach(() => { state.createPatient.mockReset(); state.analyze.mockReset(); state.updatePatient.mockReset(); state.navigate.mockReset() })

it.each([['name', 'Pamuk'], ['species', 'Kedi']] as [keyof Patient, string][])(
  'blocks a direct summary submit after changing %s and supports restoring the record', async (field, value) => {
    let tree!: ReturnType<typeof create>
    await act(async () => { tree = create(createElement(NewCase)) })
    await act(async () => state.patientStep.onPickPatient(record))
    await act(async () => state.patientStep.setField(field, value))
    expect(tree.root.findAllByType(PatientLinkNotice)).toHaveLength(1)
    await act(async () => tree.root.findByType(StepIndicator).props.onSelect(4))
    expect(state.summary.patientStepReady).toBe(false)
    await act(async () => state.summary.onSubmit())
    expect(state.createPatient).not.toHaveBeenCalled()
    expect(state.analyze).not.toHaveBeenCalled()
    expect(state.navigate).not.toHaveBeenCalled()
    expect(tree.root.findByType(StepIndicator).props.current).toBe(0)
    await act(async () => tree.root.findByType(PatientLinkNotice).props.onRestore())
    expect(tree.root.findAllByType(PatientLinkNotice)).toHaveLength(0)
    expect(state.patientStep.patient).toMatchObject({ name: 'Fındık', species: 'Köpek' })
    await act(async () => tree.unmount())
  },
)

it('explicitly unlinks a different animal while retaining the edited form', async () => {
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(NewCase)) })
  await act(async () => state.patientStep.onPickPatient(record))
  await act(async () => state.patientStep.setField('name', 'Pamuk'))
  await act(async () => tree.root.findByType(PatientLinkNotice).props.onNewPatient())
  expect(state.patientStep.linkedPatient).toBeNull()
  expect(state.patientStep.patient.name).toBe('Pamuk')
  expect(state.updatePatient).not.toHaveBeenCalled()
  await act(async () => tree.unmount())
})
