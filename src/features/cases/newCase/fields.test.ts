import { createElement, useState } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { Checks } from './fields'

/** #289: multi-select buttons tell assistive tech whether they are selected. */
function Limbs() {
  const [value, setValue] = useState<string[]>([])
  return createElement(Checks, { options: ['Sol ön', 'Sağ ön'], value, onChange: setValue })
}

it('reports and updates the pressed state of each option', () => {
  let tree!: ReturnType<typeof create>
  act(() => {
    tree = create(createElement(Limbs))
  })
  const buttons = () => tree.root.findAllByType('button')
  expect(buttons().map((b) => b.props['aria-pressed'])).toEqual([false, false])
  act(() => buttons()[0].props.onClick())
  expect(buttons().map((b) => b.props['aria-pressed'])).toEqual([true, false])
  act(() => buttons()[0].props.onClick())
  expect(buttons()[0].props['aria-pressed']).toBe(false)
  act(() => tree.unmount())
})
