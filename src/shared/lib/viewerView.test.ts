import { beforeEach, expect, it, vi } from 'vitest'
import { clearSavedViews, parseView, viewStore, type SavedView } from './viewerView'

const view: SavedView = { sop: '1.2', frame: 0, zoom: 2, panX: 5, panY: -3, wc: 40, ww: 400 }

beforeEach(() => {
  // Keys are own properties, like in a browser's storage.
  const store = Object.create({
    getItem(this: Record<string, string>, k: string) { return Object.keys(this).includes(k) ? this[k]! : null },
    setItem(this: Record<string, string>, k: string, v: string) { this[k] = v },
    removeItem(this: Record<string, string>, k: string) { delete this[k] },
  })
  vi.stubGlobal('localStorage', store)
})

it('remembers a view per reader and per case', () => {
  viewStore('a@x', 'case-1')!.save(view)
  expect(viewStore('a@x', 'case-1')!.load()).toEqual(view)
  expect(viewStore('b@x', 'case-1')!.load()).toBeNull()
  expect(viewStore('a@x', 'case-2')!.load()).toBeNull()
  expect(viewStore(null, 'case-1')).toBeUndefined()
})

it('ignores damaged or unusable values', () => {
  for (const raw of [null, 'x{', '1', '{}', JSON.stringify({ ...view, ww: 0 }), JSON.stringify({ ...view, zoom: null })]) {
    expect(parseView(raw)).toBeNull()
  }
})

it('sign-out removes the views and nothing else', () => {
  localStorage.setItem('other', '1')
  viewStore('a@x', 'case-1')!.save(view)
  clearSavedViews()
  expect(viewStore('a@x', 'case-1')!.load()).toBeNull()
  expect(localStorage.getItem('other')).toBe('1')
})

it('does not grow without end', () => {
  for (let i = 0; i < 101; i++) viewStore('a@x', `case-${i}`)!.save(view)
  expect(Object.keys(localStorage)).toHaveLength(1)
  expect(viewStore('a@x', 'case-100')!.load()).toEqual(view)
})
