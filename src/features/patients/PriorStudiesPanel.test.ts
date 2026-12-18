import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendCasePriorStudies, BackendPatient } from '../../shared/types'
import { PriorStudiesPanel } from './PriorStudiesPanel'

const api = vi.hoisted(() => ({ get: vi.fn(), link: vi.fn(), toast: vi.fn() }))
vi.mock('../../shared/api', () => ({ ApiError: class extends Error {}, BackendUnavailableError: class extends Error {}, getCasePriorStudies: api.get, linkCasePatient: api.link }))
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

it('accepts only one patient selection while the first write is in flight', async () => {
  const pending = deferred<void>()
  api.link.mockReturnValueOnce(pending.promise)
  api.get.mockResolvedValueOnce({
    patient: null, studies: [],
    suggestions: ['First', 'Second'].map(name => ({ patient: record(name), reason: 'name_species' })),
  })
  await open()
  const [first, second] = tree.root.findAllByType('button')
  act(() => {
    first.props.onClick()
    second.props.onClick()
  })
  expect(api.link).toHaveBeenCalledExactlyOnceWith('A', 'First')
  expect(first.props.disabled).toBe(true)
  await act(async () => pending.resolve())
  expect(linked).toHaveBeenCalledTimes(1)
  expect(api.get).toHaveBeenCalledTimes(2)
})

it('releases the lock after an unsuccessful unlink without dropping the old history', async () => {
  api.link.mockRejectedValueOnce(new Error('network'))
  await open()
  await act(async () => tree.root.findByType('button').props.onClick())
  expect(text()).toContain('Current')
  expect(linked).not.toHaveBeenCalled()
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' }))
  await act(async () => tree.root.findByType('button').props.onClick())
  expect(api.link).toHaveBeenCalledTimes(2)
  expect(linked).toHaveBeenCalledTimes(1)
})

it.each(['success', 'failure'])('ignores late write %s after changing cases', async outcome => {
  const pending = deferred<void>()
  api.link.mockReturnValueOnce(pending.promise)
  await open()
  act(() => tree.root.findByType('button').props.onClick())
  await act(async () => tree.update(panel('B')))
  await act(async () => {
    if (outcome === 'success') pending.resolve()
    else pending.reject(new Error('previous case'))
  })
  expect(api.toast).not.toHaveBeenCalled()
  expect(linked).not.toHaveBeenCalled()
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(tree.root.findByType('button').props.disabled).toBe(false)
})

it('closes the previous comparison and report before refreshing an unlinked case', async () => {
  const refresh = deferred<BackendCasePriorStudies>()
  const previous = history('Previous')
  previous.studies.push({
    case_id: 'prior', created_at: '2026-01-03T00:00:00Z', modality: 'MR',
    anatomical_region: 'BRAIN', status: 'approved', comparable: true,
    has_dicom: true, approved_report_version: 2,
  })
  api.get.mockResolvedValueOnce(previous).mockReturnValueOnce(refresh.promise)
  await open()
  const click = async (label: string) => {
    const button = tree.root.findAllByType('button').find(node => node.children.includes(label))
    if (!button) throw new Error(`Missing action ${label}`)
    await act(async () => button.props.onClick())
  }
  await click('patients.readReport')
  await click('patients.compare')
  expect(text()).toContain('open-report')
  expect(text()).toContain('open-comparison')
  await click('patients.unlink')
  expect(api.link).toHaveBeenCalledExactlyOnceWith('A', null)
  expect(text()).toContain('patients.loadingPrior')
  expect(text()).not.toContain('Previous')
  await act(async () => refresh.resolve({ patient: null, studies: [], suggestions: [] }))
  expect(text()).toContain('patients.notLinked')
  expect(text()).not.toContain('open-comparison')
  expect(text()).not.toContain('open-report')
})
