import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { DocumentIntake } from './DocumentIntake'
import { measuresValid } from './measures'

vi.mock('../../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key, locale: 'tr' }) }))

it('opens the file picker from the keyboard (#287)', async () => {
  const click = vi.fn()
  let tree!: ReturnType<typeof create>
  await act(async () => {
    tree = create(createElement(DocumentIntake, { files: [], setFiles: vi.fn(), onAddFiles: vi.fn() }), {
      createNodeMock: (el) => (el.type === 'input' ? { click } : null),
    })
  })
  const zone = tree.root.findByProps({ role: 'button' })
  expect(zone.props.tabIndex).toBe(0)
  expect(zone.props['aria-label']).toBeTruthy()
  for (const key of ['Enter', ' ']) {
    act(() => zone.props.onKeyDown({ key, preventDefault: vi.fn() }))
  }
  act(() => zone.props.onKeyDown({ key: 'a', preventDefault: vi.fn() }))
  expect(click).toHaveBeenCalledTimes(2)
  act(() => tree.unmount())
})

it('rejects only negative age or weight; empty stays allowed (#286)', () => {
  expect(measuresValid({ age: 0, weight: 0 })).toBe(true)
  expect(measuresValid({ age: 4, weight: 12.5 })).toBe(true)
  expect(measuresValid({ age: 4, weight: -7 })).toBe(false)
  expect(measuresValid({ age: -1, weight: 3 })).toBe(false)
})
