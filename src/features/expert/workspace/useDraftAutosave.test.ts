import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS, useDraftAutosave } from './useDraftAutosave'

type Props = { identity: string; dirty: boolean; editKey: unknown; save: () => Promise<unknown>; retry?: boolean }
function Probe(props: Props) {
  useDraftAutosave(props)
  return null
}

let win: EventTarget & Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>
beforeEach(() => {
  vi.useFakeTimers()
  win = Object.assign(new EventTarget(), {
    setTimeout: ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) => clearTimeout(id)) as typeof clearTimeout,
    setInterval: ((fn: () => void, ms: number) => setInterval(fn, ms)) as typeof setInterval,
    clearInterval: ((id: ReturnType<typeof setInterval>) => clearInterval(id)) as typeof clearInterval,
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

it('after an outage it tries again by itself, and at once when the network is back', async () => {
  const save = vi.fn(async () => false)
  const props = { identity: 'a', dirty: true, editKey: 1, save }
  const tree = mount(props)
  await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS)))
  expect(save).toHaveBeenCalledTimes(1)
  // Not an outage (say, no permission): asking again changes nothing.
  await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2)))
  expect(save).toHaveBeenCalledTimes(1)

  act(() => tree.update(createElement(Probe, { ...props, retry: true })))
  await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS)))
  expect(save).toHaveBeenCalledTimes(2)
  await act(async () => void win.dispatchEvent(new Event('online')))
  expect(save).toHaveBeenCalledTimes(3)

  act(() => tree.update(createElement(Probe, { ...props, dirty: false, retry: false })))
  await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2)))
  expect(save).toHaveBeenCalledTimes(3)
  act(() => tree.unmount())
})

it('a hanging retry is not joined by more', async () => {
  const save = vi.fn(() => new Promise<boolean>(() => undefined))
  const tree = mount({ identity: 'a', dirty: true, editKey: 1, save, retry: true })
  await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 4)))
  expect(save).toHaveBeenCalledTimes(2) // the pause in typing, and one retry
  act(() => tree.unmount())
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
