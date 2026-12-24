import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReportSections } from '../../../shared/types'
import { draftSaved, draftSent, dropDraft, keepDraft, syncKeptDraft, takeKeptDraft } from './keptDrafts'

const text = (bulgular: string): ReportSections => ({ klinikOzet: '', bulgular, degerlendirme: '', ayiriciTanilar: '', oneriler: '' })
const base = text('server')
const typed = text('typed')

let win: EventTarget
beforeEach(() => {
  win = new EventTarget()
  vi.stubGlobal('window', win)
})
afterEach(() => {
  dropDraft('a@x', 'case-1')
  vi.unstubAllGlobals()
})

it('gives the unsaved text back while the server still holds the old one', () => {
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('a@x', 'case-1', { report: base, writable: true })).toEqual({ state: 'restore', sections: typed })
  // Kept until a save succeeds: leaving again before that loses nothing.
  expect(takeKeptDraft('a@x', 'case-1', { report: base, writable: true }).state).toBe('restore')
})

it('never gives it to another reader or another case', () => {
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('b@x', 'case-1', { report: base, writable: true }).state).toBe('none')
  expect(takeKeptDraft('a@x', 'case-2', { report: base, writable: true }).state).toBe('none')
})

it('does not write over a text that changed meanwhile, or into a closed report', () => {
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('a@x', 'case-1', { report: text('colleague'), writable: true }).state).toBe('outdated')
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('a@x', 'case-1', { report: base, writable: false }).state).toBe('outdated')
  expect(takeKeptDraft('a@x', 'case-1', { report: base, writable: true }).state).toBe('none')
})

it('is silent when the save had arrived and only its answer was lost', () => {
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('a@x', 'case-1', { report: typed, writable: true }).state).toBe('none')
})

it('gives newer text back when an earlier save arrived but its answer was lost', () => {
  const x = text('x')
  keepDraft('a@x', 'case-1', x, base)
  draftSent('a@x', 'case-1', x)
  keepDraft('a@x', 'case-1', typed, base)
  expect(takeKeptDraft('a@x', 'case-1', { report: x, writable: true })).toEqual({ state: 'restore', sections: typed })
})

it('a confirmed save clears only the text it saved', () => {
  const x = text('x')
  keepDraft('a@x', 'case-1', x, base)
  draftSent('a@x', 'case-1', x)
  keepDraft('a@x', 'case-1', typed, base)
  draftSaved('a@x', 'case-1', x)
  expect(takeKeptDraft('a@x', 'case-1', { report: x, writable: true }).state).toBe('restore')
  draftSaved('a@x', 'case-1', typed)
  expect(takeKeptDraft('a@x', 'case-1', { report: x, writable: true }).state).toBe('none')
})

it('after a confirmed save, going back to an older text is somebody else changing the report', () => {
  const x = text('x')
  keepDraft('a@x', 'case-1', x, base)
  draftSent('a@x', 'case-1', x)
  keepDraft('a@x', 'case-1', typed, base)
  draftSaved('a@x', 'case-1', x)
  expect(takeKeptDraft('a@x', 'case-1', { report: base, writable: true }).state).toBe('outdated')
})

it('signing out keeps unsaved text; undoing it or closing the report forgets it', () => {
  const state = () => takeKeptDraft('a@x', 'case-1', { report: base, writable: true }).state
  syncKeptDraft('a@x', 'case-1', { text: typed, saved: base, dirty: true, caseKnown: true })
  syncKeptDraft('a@x', 'case-1', { text: typed, saved: base, dirty: false, caseKnown: false })
  expect(state()).toBe('restore')
  syncKeptDraft('a@x', 'case-1', { text: base, saved: base, dirty: false, caseKnown: true })
  expect(state()).toBe('none')
})

it('closing the tab asks while a text is kept', () => {
  const closing = () => {
    const e = new Event('beforeunload', { cancelable: true })
    win.dispatchEvent(e)
    return e.defaultPrevented
  }
  keepDraft('a@x', 'case-1', typed, base)
  expect(closing()).toBe(true)
  dropDraft('a@x', 'case-1')
  expect(closing()).toBe(false)
})
