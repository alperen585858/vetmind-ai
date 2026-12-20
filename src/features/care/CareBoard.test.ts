import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { CareBoard } from './CareBoard'

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../../shared/api', () => ({ getCareOverview: api.get }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ locale: 'tr', t: (key: string) => key }) }))
vi.mock('../../shared/shell/LocalizedLink', () => ({ LocalizedLink: () => null }))
vi.mock('../../shared/ui/SpeciesIcon3D', () => ({ SpeciesIcon3D: () => null }))
let tree: ReactTestRenderer
afterEach(() => act(() => tree?.unmount()))

it('shows an actionable error and hides only after a successful empty response', async () => {
  api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ critical: [], follow_ups: [] })
  await act(async () => { tree = create(createElement(CareBoard)) })
  expect(tree.root.findByProps({ role: 'alert' })).toBeDefined()
  expect(JSON.stringify(tree.toJSON())).toContain('care.board.loadFailed')
  await act(async () => tree.root.findByType('button').props.onClick())
  expect(tree.toJSON()).toBeNull()
  expect(api.get).toHaveBeenCalledTimes(2)
})
