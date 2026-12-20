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


it('offers a retry without requiring the user to change their query', async () => {
  api.search.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([recipient('Same')])
  await act(async () => { tree = create(modal('Same')) })
  await advance()
  const retry = tree.root.findAllByType('button').find((button) => button.props.children === 'common.retry')
  expect(retry).toBeDefined()
  await act(async () => retry!.props.onClick())
  expect(tree.root.findByProps({ role: 'listbox' }).props['aria-busy']).toBe(true)
  await advance()
  expect(api.search.mock.calls.map((call) => call[0])).toEqual(['Same', 'Same'])
  expect(tree.root.findAllByProps({ role: 'option' })).toHaveLength(1)
  expect(text()).not.toContain('messages.recipientsFailed')
})

it('cancels a request when the modal closes and ignores the result after reopening', async () => {
  let finish!: (items: BackendMessageRecipient[]) => void
  api.search.mockReturnValueOnce(new Promise<BackendMessageRecipient[]>((r) => { finish = r }))
  await act(async () => { tree = create(modal('Repeat')) })
  await advance()
  const signal = api.search.mock.calls[0][1].signal
  await act(async () => tree.update(modal('Repeat', false)))
  expect(signal.aborted).toBe(true)
  api.search.mockResolvedValueOnce([recipient('New session')])
  await act(async () => tree.update(modal('Repeat')))
  await advance()
  await act(async () => finish([recipient('Old session')]))
  expect(text()).toContain('New session')
  expect(text()).not.toContain('Old session')
})

it('cancels the debounce if input changes before the request starts', async () => {
  api.search.mockResolvedValue([recipient('Latest')])
  await act(async () => { tree = create(modal('F')) })
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  await act(async () => tree.update(modal('Fi')))
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  await act(async () => tree.update(modal('Final')))
  await advance()
  expect(api.search).toHaveBeenCalledTimes(1)
  expect(api.search.mock.calls[0][0]).toBe('Final')
})
