import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k }) }))
vi.mock('./Modal', () => ({
  Modal: (p: { onClose: () => void; footer: unknown; children: unknown }) =>
    createElement('section', { onClose: p.onClose }, p.children as never, p.footer as never),
}))
import { useConfirm } from './useConfirm'

const action = vi.fn()
let tree: ReactTestRenderer
function Page() {
  const [ask, dialog] = useConfirm()
  const run = async () => {
    if (await ask({ text: 'Sure?', action: 'Remove', danger: true })) action()
  }
  return createElement(Fragment, null, createElement('a', { onClick: () => void run() }), dialog)
}
const press = (name: string) =>
  act(async () => tree.root.findAllByType('button').find((b) => b.children.includes(name))!.props.onClick())

beforeEach(async () => {
  action.mockReset()
  await act(async () => void (tree = create(createElement(Page))))
  await act(async () => tree.root.findByType('a').props.onClick())
})

it('runs the action once, on the button that names it', async () => {
  expect(action).not.toHaveBeenCalled()
  await press('Remove')
  expect(action).toHaveBeenCalledTimes(1)
  expect(tree.root.findAllByType('section')).toHaveLength(0)
})

it('does nothing on cancel or close, and can ask again', async () => {
  await press('common.cancel')
  await act(async () => tree.root.findByType('a').props.onClick())
  await act(async () => tree.root.findByType('section').props.onClose())
  expect(action).not.toHaveBeenCalled()
  expect(tree.root.findAllByType('section')).toHaveLength(0)
})
