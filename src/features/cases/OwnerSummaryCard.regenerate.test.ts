import { createElement } from 'react'
import { act, create, type ReactTestInstance } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OwnerSummaryState } from '../../shared/api'
import { OwnerSummaryCard } from './OwnerSummaryCard'

/** Issue #300 — regenerating must not silently replace unsaved edits. */
const api = vi.hoisted(() => ({ get: vi.fn(), generate: vi.fn(), toast: vi.fn() }))
// The answer given in our own question dialog (its buttons: src/shared/ui/useConfirm.test.ts).
const confirm = vi.hoisted(() => vi.fn())
vi.mock('../../shared/ui/useConfirm', () => ({ useConfirm: () => [confirm, null] }))
vi.mock('../../shared/api', () => ({
  getOwnerSummary: api.get,
  generateOwnerSummary: api.generate,
  saveOwnerSummary: vi.fn(),
  approveOwnerSummary: vi.fn(),
  downloadOwnerSummaryPdf: vi.fn(),
}))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ pushToast: api.toast }) }))

function state(text: string): OwnerSummaryState {
  return {
    report_approved: true,
    stale: false,
    disclaimer: '',
    summary: { text, status: 'draft', source: 'template', edited: false, language: 'tr', warnings: [], approved_at: null },
  } as unknown as OwnerSummaryState
}

let tree: ReturnType<typeof create>

beforeEach(() => {
  confirm.mockReset()
  api.get.mockReset().mockResolvedValue(state('Saved text'))
  api.generate.mockReset().mockResolvedValue(state('New model text'))
})

afterEach(() => {
  act(() => tree.unmount())
})

const textarea = () => tree.root.findByType('textarea')
const textOf = (n: ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map((c) => textOf(c as ReactTestInstance | string)).join('')
const regenerate = () =>
  tree.root.findAll((n: ReactTestInstance) => n.type === 'button' && textOf(n) === 'ownerSummary.regenerate')[0]

async function openAndEdit() {
  await act(async () => {
    tree = create(createElement(OwnerSummaryCard, { caseId: 'c1', canWrite: true }))
  })
  act(() => textarea().props.onChange({ target: { value: 'My own words' } }))
}

it('keeps the edited text when the vet cancels', async () => {
  await openAndEdit()
  confirm.mockResolvedValue(false)
  await act(async () => regenerate().props.onClick())
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ text: 'ownerSummary.regenerateConfirm' }))
  expect(api.generate).not.toHaveBeenCalled()
  expect(textarea().props.value).toBe('My own words')
})

it('replaces the text when the vet confirms', async () => {
  await openAndEdit()
  confirm.mockResolvedValue(true)
  await act(async () => regenerate().props.onClick())
  expect(api.generate).toHaveBeenCalledWith('c1', 'tr')
  expect(textarea().props.value).toBe('New model text')
})

it('asks nothing when there are no unsaved edits', async () => {
  await act(async () => {
    tree = create(createElement(OwnerSummaryCard, { caseId: 'c1', canWrite: true }))
  })
  await act(async () => regenerate().props.onClick())
  expect(confirm).not.toHaveBeenCalled()
  expect(api.generate).toHaveBeenCalled()
})
