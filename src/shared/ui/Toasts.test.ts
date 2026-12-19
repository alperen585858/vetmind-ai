import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createTranslator, loadLocale } from '../../i18n'
import type { Toast } from './ToastContext'
import { Toasts } from './Toasts'

const state = vi.hoisted(() => ({
  toasts: [] as Toast[],
  dismissToast: vi.fn(),
  locale: 'tr' as 'tr' | 'en',
}))
vi.mock('../shell/AppContext', () => ({ useApp: () => state }))
vi.mock('../shell/LocaleContext', () => ({ useLocale: () => ({ t: createTranslator(state.locale) }) }))

afterEach(() => {
  state.toasts = []
  state.locale = 'tr'
  state.dismissToast.mockReset()
})

it('keeps live regions mounted and sends only errors to the urgent region', () => {
  let tree!: ReturnType<typeof create>
  act(() => { tree = create(createElement(Toasts)) })
  const status = tree.root.findByProps({ 'aria-live': 'polite' })
  const alert = tree.root.findByProps({ 'aria-live': 'assertive' })
  expect(status.children).toHaveLength(0)
  expect(alert.children).toHaveLength(0)
  state.toasts = [
    { id: 1, tone: 'success', title: 'Saved', body: 'Case 42' },
    { id: 2, tone: 'error', title: 'Upload failed', body: 'Retry later' },
    { id: 3, tone: 'warning', title: 'Review needed' },
  ]
  act(() => tree.update(createElement(Toasts)))
  expect(tree.root.findByProps({ 'aria-live': 'polite' })).toBe(status)
  expect(tree.root.findByProps({ 'aria-live': 'assertive' })).toBe(alert)
  expect(status.findAllByType('p').map((p) => p.children.join(''))).toEqual(['Saved', 'Case 42', 'Review needed'])
  expect(alert.findAllByType('p').map((p) => p.children.join(''))).toEqual(['Upload failed', 'Retry later'])
  expect(tree.root.findAllByType('p')).toHaveLength(5)
  act(() => tree.unmount())
})

it.each([['tr', 'Kapat'], ['en', 'Close']] as const)('labels dismiss buttons in %s and closes the requested toast', async (locale, name) => {
  await loadLocale(locale)
  state.locale = locale
  state.toasts = [
    { id: 7, tone: 'info', title: 'First' },
    { id: 8, tone: 'info', title: 'Second' },
  ]
  let tree!: ReturnType<typeof create>
  act(() => { tree = create(createElement(Toasts)) })
  const buttons = tree.root.findAllByType('button')
  expect(buttons.map((button) => button.props['aria-label'])).toEqual([name, name])
  act(() => buttons[1].props.onClick())
  expect(state.dismissToast).toHaveBeenCalledExactlyOnceWith(8)
  act(() => tree.unmount())
})
