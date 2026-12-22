import { useCallback, useEffect, useState } from 'react'
import {
  addLesionMask,
  deleteLesionMask,
  listLesionMasks,
  updateLesionMask,
  type LesionMask,
} from '../api/lesionMasks'
import { draftOf, EMPTY_DRAFT, withSlice, type LesionDraft, type SliceRef } from '../lib/lesionMask'
import { useCaseRecords } from './useCaseRecords'

const UNDO_STEPS = 50
/** What is being painted, with the steps back. */
type Painting = { draft: LesionDraft; past: LesionDraft[]; changed: boolean }
const NOTHING: Painting = { draft: EMPTY_DRAFT, past: [], changed: false }

/** Unsaved paintings, per reader and case: opening another case and coming back keeps them (this tab only). */
const unsaved = new Map<string, Painting>()

/** Lesions painted on the case's MR/CT series, and the one being painted now. */
export function useLesionMasks(caseId: string | null | undefined, reader: string | null | undefined, enabled: boolean) {
  const id = enabled ? (caseId ?? null) : null
  const { rows: masks, failure, mutate, reload } = useCaseRecords<LesionMask>(id, listLesionMasks)
  const key = `${reader ?? ''}|${id ?? ''}`
  const [, redraw] = useState(0)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const { draft, past, changed } = unsaved.get(key) ?? NOTHING

  const change = useCallback((next: (now: Painting) => Painting) => {
    const after = next(unsaved.get(key) ?? NOTHING)
    if (after === NOTHING) unsaved.delete(key)
    else unsaved.set(key, after)
    redraw((n) => n + 1)
  }, [key])

  const paint = useCallback((slice: SliceRef, runs: number[]) => change(({ draft: now, past: before }) => ({
    draft: withSlice(now, slice, runs),
    past: [...before, now].slice(-UNDO_STEPS),
    changed: true,
  })), [change])
  const undo = useCallback(() => change((now) => {
    const last = now.past[now.past.length - 1]
    // A name typed meanwhile is not a stroke: it stays.
    return last ? { ...now, draft: { ...last, label: now.draft.label }, past: now.past.slice(0, -1) } : now
  }), [change])
  const rename = useCallback((label: string) => change((now) => ({ ...now, draft: { ...now.draft, label }, changed: true })), [change])
  const discard = useCallback(() => change(() => NOTHING), [change])
  const edit = useCallback((mask: LesionMask) => change(() => ({ draft: draftOf(mask), past: [], changed: false })), [change])

  const save = useCallback(async () => {
    const sent = unsaved.get(key)
    if (!id || !sent?.draft.slices.size) return
    const { maskId, revision, label, slices } = sent.draft
    const body = { label: label.trim(), slices: [...slices.values()] }
    setSavingKey(key)
    const saved = await mutate(() => maskId ? updateLesionMask(id, maskId, { ...body, revision }) : addLesionMask(id, body))
    setSavingKey(null)
    // After a failure the painting stays, to try again.
    if (saved) {
      unsaved.delete(key)
      redraw((n) => n + 1)
    }
  }, [id, key, mutate])

  const remove = useCallback(async (maskId: string) => { if (id) await mutate(() => deleteLesionMask(id, maskId)) }, [id, mutate])

  const dirty = changed && (draft.slices.size > 0 || draft.maskId !== null)
  useEffect(() => {
    if (!dirty) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [dirty])

  return {
    masks,
    failure,
    reload,
    remove,
    draft,
    dirty,
    canUndo: past.length > 0,
    saving: savingKey === key,
    paint,
    undo,
    rename,
    discard,
    edit,
    save,
  }
}

export type LesionPainter = ReturnType<typeof useLesionMasks>
