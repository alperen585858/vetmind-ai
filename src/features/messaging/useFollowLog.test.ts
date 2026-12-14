import { createElement, useRef } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useFollowLog } from './useFollowLog'

/** #307: a reader scrolled up keeps their place when a message arrives. */
const el = { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 }
let api: ReturnType<typeof useFollowLog>

function Log(props: { threadId: string; size: number; lastIsMine: boolean }) {
  const ref = useRef(el as unknown as HTMLElement)
  api = useFollowLog(ref, props)
  return null
}

function render(size: number, lastIsMine = false, threadId = 't1') {
  return createElement(Log, { threadId, size, lastIsMine })
}

it('follows while at the bottom, holds while reading above, and resumes on request', () => {
  let tree!: ReturnType<typeof create>
  act(() => {
    tree = create(render(10))
  })
  expect(el.scrollTop).toBe(1000)

  // The reader scrolls to the top; a message from the other side arrives.
  act(() => {
    el.scrollTop = 0
    api.onLogScroll()
  })
  el.scrollHeight = 1200
  act(() => tree.update(render(11)))
  expect(el.scrollTop).toBe(0)
  expect(api.newBelow).toBe(true)

  act(() => api.scrollToEnd())
  expect(el.scrollTop).toBe(1200)
  expect(api.newBelow).toBe(false)

  // Own message: always shown, even after scrolling up.
  act(() => {
    el.scrollTop = 0
    api.onLogScroll()
  })
  el.scrollHeight = 1300
  act(() => tree.update(render(12, true)))
  expect(el.scrollTop).toBe(1300)

  // Another conversation opens at its end.
  act(() => {
    el.scrollTop = 0
    api.onLogScroll()
  })
  act(() => tree.update(render(12, false, 't2')))
  expect(el.scrollTop).toBe(1300)
  act(() => tree.unmount())
})
