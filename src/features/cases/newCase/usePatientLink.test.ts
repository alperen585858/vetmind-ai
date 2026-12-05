import { createElement, useState } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { BackendPatient } from '../../../shared/types'
import { EMPTY_PATIENT } from './constants'
import { usePatientLink } from './usePatientLink'
const api = vi.hoisted(() => ({ update: vi.fn() }))
vi.mock('../../../shared/api', () => ({ updatePatient: api.update, toBackendSpecies: (s: string) => s === 'Köpek' ? 'canine' : s === 'Kedi' ? 'feline' : 'other' }))
const record = { patient_id: 'A', name: 'Fındık', species: 'canine', microchip: 'unchanged' } as BackendPatient
beforeEach(() => { api.update.mockReset() })

async function harness() {
  let state!: ReturnType<typeof usePatientLink>
  let edit!: (name: string) => void
  let current = EMPTY_PATIENT
  function Host() {
    const [patient, setPatient] = useState(EMPTY_PATIENT)
    current = patient
    edit = (name) => setPatient((p) => ({ ...p, name }))
    state = usePatientLink(patient, setPatient)
    return null
  }
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(Host)) })
  await act(async () => state.pickPatient(record))
  return { get state() { return state }, get patient() { return current }, edit: (name: string) => edit(name), close: () => act(async () => tree.unmount()) }
}

it('does not update the registered patient while typing; restores only identity fields', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  expect(h.state.conflict).toBe(true)
  expect(api.update).not.toHaveBeenCalled()
  await act(async () => h.state.restoreIdentity())
  expect(h.patient.name).toBe('Fındık')
  expect(h.state.conflict).toBe(false)
  await h.close()
})
it('keeps edited fields when explicitly continuing as another patient', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  await act(async () => h.state.pickPatient(null))
  expect(h.patient.name).toBe('Pamuk')
  expect(h.state.linkedPatient).toBeNull()
  expect(h.state.conflict).toBe(false)
  expect(api.update).not.toHaveBeenCalled()
  await h.close()
})
it('updates only name and species after explicit correction', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  api.update.mockResolvedValue({ ...record, name: 'Pamuk' })
  await act(async () => h.state.updateIdentity())
  expect(api.update).toHaveBeenCalledExactlyOnceWith('A', { name: 'Pamuk', species: 'canine' })
  expect(h.state.conflict).toBe(false)
  expect(h.state.linkedPatient?.patient_id).toBe('A')
  await h.close()
})
it('keeps the conflict after a failed save and supports retry', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => h.state.updateIdentity())
  expect(h.state.saveFailed).toBe(true)
  expect(h.state.conflict).toBe(true)
  expect(h.state.linkedPatient?.name).toBe('Fındık')
  api.update.mockResolvedValueOnce({ ...record, name: 'Pamuk' })
  await act(async () => h.state.updateIdentity())
  expect(h.state.saveFailed).toBe(false)
  expect(h.state.conflict).toBe(false)
  await h.close()
})
it('deduplicates save clicks and ignores a response after selecting another record', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  let finish!: (value: BackendPatient) => void
  api.update.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  let save!: Promise<void>
  await act(async () => { save = h.state.updateIdentity(); void h.state.updateIdentity() })
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(h.state.saving).toBe(true)
  await act(async () => h.state.pickPatient({ ...record, patient_id: 'B', name: 'Boncuk' }))
  await act(async () => { finish({ ...record, name: 'Pamuk' }); await save })
  expect(h.state.linkedPatient?.patient_id).toBe('B')
  expect(h.patient.name).toBe('Boncuk')
  expect(h.state.saving).toBe(false)
  await h.close()
})
it('preserves edits made after a save starts and requires reconciling them too', async () => {
  const h = await harness()
  await act(async () => h.edit('Pamuk'))
  let finish!: (value: BackendPatient) => void
  api.update.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  let save!: Promise<void>
  await act(async () => { save = h.state.updateIdentity() })
  await act(async () => h.edit('Boncuk'))
  await act(async () => { finish({ ...record, name: 'Pamuk' }); await save })
  expect(h.patient.name).toBe('Boncuk')
  expect(h.state.conflict).toBe(true)
  await h.close()
})
