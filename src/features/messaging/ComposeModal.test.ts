import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ComposeModal } from './ComposeModal'
import type { BackendMessageRecipient } from '../../shared/types'

const api = vi.hoisted(() => ({ search: vi.fn() }))
vi.mock('./api', () => ({ listMessageRecipients: api.search }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key }) }))
vi.mock('../../shared/ui/Modal', () => ({ Modal: ({ children }: { children: unknown }) => children }))
const select = vi.fn()
const noop = () => {}
const recipient = (name: string) => ({ subject: name, role: 'vet', display_name: name }) as BackendMessageRecipient
const modal = (q: string, open = true) => createElement(ComposeModal, {
  open, onClose: noop, recipient: null, onRecipient: select, recipientQuery: q, onRecipientQuery: noop,
  subject: '', onSubject: noop, body: '', onBody: noop, busy: false, onSend: noop,
})
let tree: ReactTestRenderer
const text = () => JSON.stringify(tree.toJSON())
const advance = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(210) }) }
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
})
afterEach(() => { act(() => tree?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers() })

it('retires old options immediately when the query changes, including during debounce', async () => {
  api.search.mockResolvedValueOnce([recipient('First')]).mockResolvedValueOnce([recipient('Second')])
  await act(async () => { tree = create(modal('First')) })
  await advance()
  expect(tree.root.findAllByProps({ role: 'option' })).toHaveLength(1)
  await act(async () => tree.update(modal('Second')))
  expect(tree.root.findAllByProps({ role: 'option' })).toHaveLength(0)
  expect(text()).toContain('messages.recipientsLoading')
  await advance()
  await act(async () => tree.root.findByProps({ role: 'option' }).props.onClick())
  expect(select).toHaveBeenCalledWith(recipient('Second'))
})

it('ignores the old response and displays an error rather than stale options', async () => {
  let resolve!: (items: BackendMessageRecipient[]) => void
  api.search.mockReturnValueOnce(new Promise<BackendMessageRecipient[]>((r) => { resolve = r }))
  api.search.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { tree = create(modal('First')) })
  await advance()
  await act(async () => tree.update(modal('Second')))
  await advance()
  await act(async () => resolve([recipient('First')]))
  expect(tree.root.findAllByProps({ role: 'option' })).toHaveLength(0)
  expect(text()).toContain('messages.recipientsFailed')
})
