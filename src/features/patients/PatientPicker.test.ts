import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendPatient } from '../../shared/types'
import { PatientPicker } from './PatientPicker'

const search = vi.hoisted(() => vi.fn())
vi.mock('../../shared/api', () => ({ searchPatients: search, toBackendSpecies: () => 'canine' }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k }) }))

const patient = (name: string) => ({ name, patient_id: name, species: 'canine' } as BackendPatient)
const onSelect = vi.fn()
let tree: ReactTestRenderer
const text = () => JSON.stringify(tree.toJSON())
const buttons = () => tree.root.findAllByType('button')

async function mount(selected: BackendPatient | null = null, typedName = '') {
  await act(async () => {
    tree = create(createElement(PatientPicker, { selected, onSelect, typedName, typedSpecies: 'Köpek' }))
  })
}

function type(value: string) {
  act(() => tree.root.findByType('input').props.onChange({ target: { value } }))
}

async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  search.mockReset().mockResolvedValue([])
  onSelect.mockReset()
})

afterEach(() => {
  act(() => tree.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('retires clickable results immediately and waits for a successful empty reply', async () => {
  await mount()
  search.mockResolvedValueOnce([patient('Luna')])
  type('Lu')
  await settle()
  expect(buttons()).toHaveLength(1)
  type('Milo')
  expect(buttons()).toHaveLength(0)
  expect(text()).not.toContain('patients.noResults')
  expect(tree.root.findByProps({ role: 'status' })).toBeDefined()
  await settle()
  expect(text()).toContain('patients.noResults')
})

it('keeps the latest selectable patient when an aborted request finishes last', async () => {
  await mount()
  let resolve!: (rows: BackendPatient[]) => void
  search.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  type('Old')
  await settle()
  const signal = search.mock.calls[1][1].signal
  const current = patient('New')
  search.mockResolvedValueOnce([current])
  type('New')
  expect(signal.aborted).toBe(true)
  await settle()
  await act(async () => resolve([patient('Old')]))
  act(() => buttons()[0].props.onClick())
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(current)
})

it('does not search whitespace or leave a scheduled request after clearing', async () => {
  await mount()
  type('partial')
  type('  ')
  await settle()
  expect(search).toHaveBeenCalledTimes(1)
  expect(text()).not.toContain('patients.noResults')
})

it('retries a failed query without presenting it as an empty result', async () => {
  await mount()
  search.mockRejectedValueOnce(new Error('offline'))
  type(' Luna ')
  await settle()
  expect(tree.root.findByProps({ role: 'alert' })).toBeDefined()
  expect(text()).not.toContain('patients.noResults')
  search.mockResolvedValueOnce([patient('Luna')])
  act(() => buttons()[0].props.onClick())
  await settle()
  expect(search).toHaveBeenLastCalledWith('Luna', expect.anything())
  expect(text()).toContain('Luna')
  expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
})

it('allows unlinking a selected patient without a directory request', async () => {
  await mount(patient('Luna'))
  expect(search).not.toHaveBeenCalled()
  act(() => buttons()[0].props.onClick())
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(null)
})

it('keeps manual lookup available when recent patients cannot be loaded', async () => {
  search.mockRejectedValueOnce(new Error('unavailable'))
  await mount(null, 'Luna')
  search.mockResolvedValueOnce([patient('Milo')])
  type('Milo')
  await settle()
  act(() => buttons()[0].props.onClick())
  expect(onSelect).toHaveBeenCalledWith(patient('Milo'))
})

it('hides namesake suggestions while searching and restores them on clear', async () => {
  search.mockResolvedValueOnce([patient('Luna')])
  await mount(null, 'Luna')
  expect(text()).toContain('patients.namesakeTitle')
  type('Milo')
  expect(buttons()).toHaveLength(0)
  type('')
  expect(buttons()).toHaveLength(1)
})
