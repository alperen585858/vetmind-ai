import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { VetCase } from '../../shared/types'

const api = vi.hoisted(() => ({ recordOutcome: vi.fn(), role: 'vet' }))
vi.mock('../../shared/api', () => ({ recordOutcome: api.recordOutcome }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k, locale: 'tr' }) }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ role: api.role, pushToast: vi.fn() }) }))
import { CaseOutcomeCard } from './CaseOutcomeCard'

const row = (over: Partial<VetCase> = {}) => ({ id: 'c1', backendCaseId: 'c1', status: 'onaylandi', ...over }) as VetCase
const outcome = { source: 'surgery', match: 'matches', note: 'Disk', recorded_by: 'vet@x', recorded_at: '2026-12-16T10:00:00Z' } as const
const changed = vi.fn()
let tree: ReactTestRenderer
const show = (c: VetCase) => act(async () => void (tree = create(createElement(CaseOutcomeCard, { c, onChanged: changed }))))
const button = (key: string) => tree.root.findAllByType('button').find((b) => JSON.stringify(b.props.children)?.includes(key))!

beforeEach(() => {
  api.role = 'vet'
  changed.mockReset()
  api.recordOutcome.mockReset().mockResolvedValue({})
})

it('asks only the clinic, and only after the approval', async () => {
  await show(row({ status: 'uzman' as VetCase['status'] }))
  expect(tree.toJSON()).toBeNull()
  api.role = 'expert'
  await show(row())
  expect(tree.toJSON()).toBeNull()
  await show(row({ outcome }))
  expect(JSON.stringify(tree.toJSON())).toContain('Disk')
  expect(tree.root.findAllByType('button')).toHaveLength(0)
})

it('can be saved once everything is said', async () => {
  await show(row())
  await act(async () => button('care.outcome.add').props.onClick())
  const save = () => tree.root.findAllByType('button').find((b) => b.props.type === 'submit')!
  expect(save().props.disabled).toBe(true)
  await act(async () => button('care.outcome.sources.surgery').props.onClick())
  await act(async () => button('care.outcome.matches.differs').props.onClick())
  await act(async () => tree.root.findByType('textarea').props.onChange({ target: { value: ' Kitle ' } }))
  expect(save().props.disabled).toBe(false)
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }))
  expect(api.recordOutcome).toHaveBeenCalledWith('c1', { source: 'surgery', match: 'differs', note: 'Kitle' })
  expect(changed).toHaveBeenCalledTimes(1)
})
