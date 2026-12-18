import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendCasePriorStudies, BackendPatient } from '../../shared/types'
import { PriorStudiesPanel } from './PriorStudiesPanel'

const api = vi.hoisted(() => ({ get: vi.fn(), link: vi.fn(), toast: vi.fn() }))
vi.mock('../../shared/api', () => ({ getCasePriorStudies: api.get, linkCasePatient: api.link }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ pushToast: api.toast }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'en' }) }))
vi.mock('../../shared/shell/LocalizedLink', () => ({ LocalizedLink: () => null }))
vi.mock('./PatientPicker', () => ({ PatientPicker: () => 'picker' }))
vi.mock('./PriorReport', () => ({ PriorReport: () => 'open-report' }))
vi.mock('./ComparisonViewer', () => ({ ComparisonViewer: () => 'open-comparison' }))

const linked = vi.fn()
const record = (name: string) => ({ patient_id: name, name, species: 'canine' } as BackendPatient)
function history(name: string): BackendCasePriorStudies {
  return { patient: record(name), studies: [], suggestions: [] }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

let tree: ReactTestRenderer
const panel = (caseId: string, canLink = true) => createElement(PriorStudiesPanel, { caseId, canLink, onLinked: linked })
const text = () => JSON.stringify(tree.toJSON())
async function open(id = 'A', canLink = true) {
  await act(async () => { tree = create(panel(id, canLink)) })
}

beforeEach(() => {
  vi.resetAllMocks()
  api.get.mockResolvedValue(history('Current'))
  api.link.mockResolvedValue({})
})

afterEach(() => act(() => { tree.unmount() }))

it('keeps the active case when the previous history arrives last', async () => {
  const old = deferred<BackendCasePriorStudies>()
  api.get.mockReturnValueOnce(old.promise)
  await open()
  await act(async () => tree.update(panel('B')))
  expect(text()).toContain('Current')
  await act(async () => old.resolve(history('Obsolete')))
  expect(text()).not.toContain('Obsolete')
  expect(text()).toContain('Current')
  expect(api.get.mock.calls[0][1].signal.aborted).toBe(true)
})

it('ignores a late failure from a previous case even after revisiting its ID', async () => {
  const old = deferred<BackendCasePriorStudies>()
  api.get.mockReturnValueOnce(old.promise)
  await open()
  await act(async () => tree.update(panel('B')))
  await act(async () => tree.update(panel('A')))
  await act(async () => old.reject(new Error('old request')))
  expect(text()).toContain('Current')
})

it('starts a new case without the previous patient search', async () => {
  api.get.mockResolvedValue({ patient: null, studies: [], suggestions: [] })
  await open()
  act(() => tree.root.findByType('button').props.onClick())
  expect(text()).toContain('picker')
  await act(async () => tree.update(panel('B')))
  expect(text()).not.toContain('picker')
  expect(text()).toContain('patients.searchToLink')
})

it('retries a failed history read without enabling patient edits for a read-only user', async () => {
  api.get.mockRejectedValueOnce(new Error('offline'))
  const retry = deferred<BackendCasePriorStudies>()
  api.get.mockReturnValueOnce(retry.promise)
  await open('B', false)
  expect(tree.root.findByProps({ role: 'alert' })).toBeDefined()
  expect(text()).not.toContain('patients.noPrior')
  act(() => tree.root.findByType('button').props.onClick())
  expect(text()).toContain('patients.loadingPrior')
  expect(api.get.mock.calls.map(call => call[0])).toEqual(['B', 'B'])
  await act(async () => retry.resolve(history('Recovered')))
  expect(text()).toContain('Recovered')
  expect(tree.root.findAllByType('button')).toHaveLength(0)
  expect(api.link).not.toHaveBeenCalled()
})
