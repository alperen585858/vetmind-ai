import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getOwnLeave: vi.fn(), saveOwnLeave: vi.fn() }))
vi.mock('../../shared/api', () => api)
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k, locale: 'tr' }) }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ pushToast: vi.fn() }) }))
import { OwnLeaveCard } from './OwnLeaveCard'

let tree: ReactTestRenderer
const shown = () => JSON.stringify(tree.toJSON())
const open = () => act(async () => void (tree = create(createElement(OwnLeaveCard))))
const button = (name: string) => tree.root.findAllByType('button').find((b) => JSON.stringify(b.props.children).includes(name))!

beforeEach(() => {
  api.getOwnLeave.mockReset().mockResolvedValue({ away_until: null, locked: false })
  api.saveOwnLeave.mockReset().mockImplementation(async (d: string | null) => ({ away_until: d, locked: false }))
})

it('saves a leave and ends it', async () => {
  await open()
  expect(shown()).not.toContain('ownLeave.end"')
  await act(async () => tree.root.findByType('input').props.onChange({ target: { value: '2999-01-05' } }))
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }))
  expect(api.saveOwnLeave).toHaveBeenLastCalledWith('2999-01-05')
  expect(shown()).toContain('ownLeave.active')
  await act(async () => button('ownLeave.end').props.onClick())
  expect(api.saveOwnLeave).toHaveBeenLastCalledWith(null)
  expect(shown()).not.toContain('ownLeave.active')
})

it('a failed save keeps the chosen day and says so', async () => {
  await open()
  api.saveOwnLeave.mockRejectedValue(new Error('offline'))
  await act(async () => tree.root.findByType('input').props.onChange({ target: { value: '2999-01-05' } }))
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }))
  expect(shown()).toContain('ownLeave.failed')
  expect(shown()).not.toContain('ownLeave.active')
  expect(tree.root.findByType('input').props.value).toBe('2999-01-05')
})

it('offers no field on a shared demo account', async () => {
  api.getOwnLeave.mockResolvedValue({ away_until: null, locked: true })
  await open()
  expect(tree.root.findAllByType('input')).toHaveLength(0)
  expect(shown()).toContain('ownLeave.locked')
})
