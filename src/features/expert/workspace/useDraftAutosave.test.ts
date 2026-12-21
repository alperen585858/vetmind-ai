import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AUTOSAVE_DELAY_MS, useDraftAutosave } from './useDraftAutosave'

type Props = { identity: string; dirty: boolean; editKey: unknown; save: () => Promise<unknown> }
function Probe(props: Props) {
  useDraftAutosave(props)
  return null
}

let win: EventTarget & { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
beforeEach(() => {
  vi.useFakeTimers()
  win = Object.assign(new EventTarget(), {
    setTimeout: ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) => clearTimeout(id)) as typeof clearTimeout,
  })
  vi.stubGlobal('window', win)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(props: Props) {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(createElement(Probe, props))
  })
  return tree
}

it('saves after a pause in typing, and each edit restarts the pause', () => {
  const save = vi.fn(async () => true)
  const tree = mount({ identity: 'a', dirty: true, editKey: 1, save })
  act(() => {
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS - 100)
  })
  act(() => tree.update(createElement(Probe, { identity: 'a', dirty: true, editKey: 2, save })))
  act(() => {
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS - 100)
  })
  expect(save).not.toHaveBeenCalled()
  act(() => {
    vi.advanceTimersByTime(200)
  })
  expect(save).toHaveBeenCalledTimes(1)
})

it('saves nothing when the text is already saved', () => {
  const save = vi.fn(async () => true)
  const tree = mount({ identity: 'a', dirty: false, editKey: 1, save })
  act(() => {
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS * 3)
  })
  act(() => tree.unmount())
  expect(save).not.toHaveBeenCalled()
})

it('leaving the page saves unsaved text right away', () => {
  const save = vi.fn(async () => true)
  const tree = mount({ identity: 'a', dirty: true, editKey: 1, save })
  act(() => tree.unmount())
  expect(save).toHaveBeenCalledTimes(1)
})

it('a case switch saves the previous case with its own save, not the new one', () => {
  const saveA = vi.fn(async () => true)
  const saveB = vi.fn(async () => true)
  const tree = mount({ identity: 'a', dirty: true, editKey: 1, save: saveA })
  act(() => tree.update(createElement(Probe, { identity: 'b', dirty: false, editKey: 2, save: saveB })))
  expect(saveA).toHaveBeenCalledTimes(1)
  expect(saveB).not.toHaveBeenCalled()
  act(() => tree.unmount())
})

/** Browsers let a page set returnValue on this event; Node's Event has only a getter. */
const beforeUnload = () =>
  Object.defineProperty(new Event('beforeunload', { cancelable: true }), 'returnValue', { value: undefined, writable: true })

it('closing the tab with unsaved text asks first', () => {
  const tree = mount({ identity: 'a', dirty: true, editKey: 1, save: async () => true })
  const ev = beforeUnload()
  win.dispatchEvent(ev)
  expect(ev.defaultPrevented).toBe(true)
  act(() => tree.update(createElement(Probe, { identity: 'a', dirty: false, editKey: 1, save: async () => true })))
  const ev2 = beforeUnload()
  win.dispatchEvent(ev2)
  expect(ev2.defaultPrevented).toBe(false)
  act(() => tree.unmount())
})
