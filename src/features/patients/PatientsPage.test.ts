import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendPatient } from '../../shared/types'
import PatientsPage from './PatientsPage'

const api = vi.hoisted(() => ({ search: vi.fn(), navigate: vi.fn() }))
vi.mock('../../shared/api', () => ({ searchPatients: api.search }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => api.navigate }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('./PatientBackfillCard', () => ({ PatientBackfillCard: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('../../shared/ui/SpeciesIcon3D', () => ({ SpeciesIcon3D: () => null }))

function patient(name: string): BackendPatient {
  return { name, patient_id: name, species: 'canine', updated_at: '2026-12-01T12:00:00Z' } as BackendPatient
}

let tree: ReturnType<typeof create>
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  api.search.mockReset()
  api.navigate.mockReset()
})

afterEach(() => {
  if (tree) act(() => tree.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function openDirectory() {
  api.search.mockResolvedValueOnce([patient('Old')])
  await act(async () => { tree = create(createElement(PatientsPage)) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(tree.root.findAllByType('button')).toHaveLength(1)
}

function type(query: string) {
  act(() => tree.root.findByType('input').props.onChange({ target: { value: query } }))
}

it('removes old rows during debounce and ignores a late result even if transport resolves after abort', async () => {
  await openDirectory()
  let resolveFirst!: (rows: BackendPatient[]) => void
  api.search.mockImplementationOnce(() => new Promise<BackendPatient[]>((done) => { resolveFirst = done }))
  type('First')
  expect(tree.root.findAllByType('button')).toHaveLength(0)
  expect(tree.root.findByProps({ role: 'status' })).toBeDefined()
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  const signal: AbortSignal = api.search.mock.calls[1][1].signal
  api.search.mockResolvedValueOnce([patient('Latest')])
  type('Latest')
  expect(signal.aborted).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  await act(async () => resolveFirst([patient('First')]))
  const rows = tree.root.findAllByType('button')
  expect(rows).toHaveLength(1)
  act(() => rows[0].props.onClick())
  expect(api.navigate).toHaveBeenCalledExactlyOnceWith('/hastalar/Latest')
})

it('clears an old error while loading the next query and then shows its empty state', async () => {
  await openDirectory()
  api.search.mockRejectedValueOnce(new Error('offline'))
  type('Unavailable')
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  expect(JSON.stringify(tree.toJSON())).toContain('patients.page.loadFailed')
  api.search.mockResolvedValueOnce([])
  type('Missing')
  expect(JSON.stringify(tree.toJSON())).not.toContain('patients.page.loadFailed')
  expect(tree.root.findAllByType('button')).toHaveLength(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  expect(JSON.stringify(tree.toJSON())).toContain('patients.page.noMatch')
  expect(api.navigate).not.toHaveBeenCalled()
})
