import React from 'react'
import { create, act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  preview: vi.fn(), apply: vi.fn(), toast: vi.fn(), role: 'clinic_owner', t: (k: string) => k,
}))
vi.mock('../../shared/api', () => ({ previewPatientBackfill: m.preview, applyPatientBackfill: m.apply }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ role: m.role, pushToast: m.toast }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: m.t }) }))
import { PatientBackfillCard } from './PatientBackfillCard'

const empty = { applied: false, patients: 0, cases: 0, ambiguous: [], existing: [], planned: [] }
const planned = { ...empty, patients: 2, cases: 3 }
let tree: ReactTestRenderer | undefined
const applied = vi.fn()

async function mount() {
  await act(async () => { tree = create(React.createElement(PatientBackfillCard, { onApplied: applied })) })
}
const text = () => JSON.stringify(tree?.toJSON())
const button = (label: string) => tree!.root.findAllByType('button').find(b => b.children.includes(label))!
beforeEach(() => { vi.resetAllMocks(); applied.mockClear(); m.role = 'clinic_owner' })
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined })

it('distinguishes a failed preview from a successful empty result', async () => {
  m.preview.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(empty)
  await mount()
  expect(text()).toContain('patients.backfill.previewFailed')
  await act(async () => button('common.retry').props.onClick())
  expect(tree!.toJSON()).toBeNull()
  expect(m.preview).toHaveBeenCalledTimes(2)
})

it('shows available records after retrying a failed preview', async () => {
  m.preview.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(planned)
  await mount()
  await act(async () => button('common.retry').props.onClick())
  expect(text()).toContain('patients.backfill.summary')
  expect(text()).not.toContain('patients.backfill.previewFailed')
  expect(button('patients.backfill.create')).toBeDefined()
})

it('refreshes the patient list once after creation even if preview refresh fails', async () => {
  m.preview.mockResolvedValueOnce(planned).mockRejectedValueOnce(new Error('preview down')).mockResolvedValueOnce(empty)
  m.apply.mockResolvedValue({ ...planned, applied: true })
  await mount()
  await act(async () => button('patients.backfill.create').props.onClick())
  await act(async () => {
    const confirm = button('patients.backfill.confirmButton')
    confirm.props.onClick()
    confirm.props.onClick()
  })
  expect(m.apply).toHaveBeenCalledTimes(1)
  expect(applied).toHaveBeenCalledTimes(1)
  expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }))
  expect(text()).toContain('patients.backfill.previewFailed')
  await act(async () => button('common.retry').props.onClick())
  expect(m.apply).toHaveBeenCalledTimes(1)
  expect(tree!.toJSON()).toBeNull()
})

it('never makes the preview request for an unauthorized role', async () => {
  m.role = 'vet'
  await mount()
  expect(tree!.toJSON()).toBeNull()
  expect(m.preview).not.toHaveBeenCalled()
})

it('does not publish a delayed preview after the allowed role changes', async () => {
  let resolve!: (value: typeof planned) => void
  m.preview.mockImplementation(() => new Promise(r => { resolve = r }))
  await mount()
  expect(text()).toContain('patients.backfill.loading')
  m.role = 'vet'
  await act(async () => tree!.update(React.createElement(PatientBackfillCard, { onApplied: applied })))
  await act(async () => resolve(planned))
  expect(tree!.toJSON()).toBeNull()
})
