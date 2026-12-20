import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { ComparisonViewer } from './ComparisonViewer'
import type { BackendPriorStudy } from '../../shared/types'

const viewer = vi.hoisted(() => vi.fn())
vi.mock('../../shared/dicom/DicomViewer', () => ({ DicomViewer: (props: unknown) => { viewer(props); return null } }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ role: 'vet' }) }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ locale: 'en', t: (key: string) => key }) }))
vi.mock('../../shared/hooks/useCaseMarks', () => ({ useCaseMarks: () => ({ marks: [], failure: null }) }))
vi.mock('./useCaseFrames', () => ({ useCaseFrames: () => ({ frames: [], total: 110, loadedFiles: 96, loading: false, empty: false, loadMore: vi.fn() }) }))
const compare = (id: string, date = '20261101') => createElement(ComparisonViewer, {
  currentCaseId: 'a', currentDate: new Date('2026-12-01T12:00:00Z'),
  prior: { case_id: id, study_date: date, created_at: '2026-11-01', modality: 'MR', anatomical_region: 'BRAIN' } as BackendPriorStudy,
  onClose: vi.fn(),
})
let tree: ReactTestRenderer
afterEach(() => act(() => tree?.unmount()))

it('clears the transient measurement delta when the compared pair changes', async () => {
  await act(async () => { tree = create(compare('b')) })
  const [a,b] = viewer.mock.calls.slice(-2)
  await act(async () => { a[0].onMeasureMm(50); b[0].onMeasureMm(25) })
  expect(tree.root.findAllByProps({ role: 'status' })).toHaveLength(1)
  await act(async () => tree.update(compare('c')))
  expect(tree.root.findAllByProps({ role: 'status' })).toHaveLength(0)
})

it('labels the same calendar day and later studies consistently', async () => {
  await act(async () => { tree = create(compare('b', '20261201')) })
  expect(JSON.stringify(tree.toJSON())).toContain('patients.sameDay')
  await act(async () => tree.update(compare('c', '20261215')))
  expect(JSON.stringify(tree.toJSON())).toContain('patients.later')
  expect(JSON.stringify(tree.toJSON())).not.toContain('patients.ago')
})
