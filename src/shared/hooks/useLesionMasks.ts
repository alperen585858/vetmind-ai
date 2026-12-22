import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { ApiError } from '../api/client'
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
type Painting = { draft: LesionDraft; past: LesionDraft[]; changed: boolean; saving: boolean }
const NOTHING: Painting = { draft: EMPTY_DRAFT, past: [], changed: false, saving: false }
const isDirty = ({ draft, changed }: Painting) => changed && (draft.slices.size > 0 || draft.maskId !== null)

/**
 * Unsaved paintings, per reader and case. Outside the component, so opening another page and
 * coming back keeps them, also while a save is on its way (this tab only).
 */
const unsaved = new Map<string, Painting>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
/** Closing the tab loses every painting, whichever case is open. */
const askBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()

function change(key: string, next: (now: Painting) => Painting) {
  const after = next(unsaved.get(key) ?? NOTHING)
  if (after === NOTHING) unsaved.delete(key)
  else unsaved.set(key, after)
  if ([...unsaved.values()].some(isDirty)) window.addEventListener('beforeunload', askBeforeUnload)
  else window.removeEventListener('beforeunload', askBeforeUnload)
  listeners.forEach((tell) => tell())
}

/** Lesions painted on the case's MR/CT series, and the one being painted now. */
export function useLesionMasks(
  caseId: string | null | undefined,
  reader: string | null | undefined,
  { enabled, locked }: { enabled: boolean; locked: boolean },
) {
  const id = enabled ? (caseId ?? null) : null
  const { rows: masks, failure, mutate, reload } = useCaseRecords<LesionMask>(id, listLesionMasks)
  const key = `${reader ?? ''}|${id ?? ''}`
  const painting = useSyncExternalStore(subscribe, () => unsaved.get(key) ?? NOTHING)
  const { draft, past, saving } = painting

  /** What is being saved does not change under the request. */
  const edited = useCallback(
    (next: (now: Painting) => Painting) => change(key, (now) => (now.saving ? now : next(now))),
    [key],
  )
  const paint = useCallback((slice: SliceRef, runs: number[]) => edited((now) => ({
    ...now,
    draft: withSlice(now.draft, slice, runs),
    past: [...now.past, now.draft].slice(-UNDO_STEPS),
    changed: true,
  })), [edited])
  const undo = useCallback(() => edited((now) => {
    const last = now.past[now.past.length - 1]
    // A name typed meanwhile is not a stroke: it stays.
    return last ? { ...now, draft: { ...last, label: now.draft.label }, past: now.past.slice(0, -1) } : now
  }), [edited])
  const rename = useCallback((label: string) => edited((now) => ({ ...now, draft: { ...now.draft, label }, changed: true })), [edited])
  const discard = useCallback(() => edited(() => NOTHING), [edited])
  const edit = useCallback((mask: LesionMask) => edited(() => ({ ...NOTHING, draft: draftOf(mask) })), [edited])

  // The report is approved: this painting can no longer be saved (the approval asked about it).
  const left = locked && painting !== NOTHING && !saving
  useEffect(() => { if (left) discard() }, [left, discard])

  const savedHere = useRef(false)
  const save = useCallback(async () => {
    const sent = unsaved.get(key)
    if (!id || !sent?.draft.slices.size || sent.saving) return
    const { maskId, revision, label, slices } = sent.draft
    const body = { label: label.trim(), slices: [...slices.values()] }
    savedHere.current = true
    change(key, (now) => ({ ...now, saving: true }))
    let gone = false
    const saved = await mutate(async () => {
      try {
        return await (maskId ? updateLesionMask(id, maskId, { ...body, revision }) : addLesionMask(id, body))
      } catch (error) {
        gone = error instanceof ApiError && ['mask_changed', 'mask_not_found'].includes(error.code ?? '')
        throw error
      }
    })
    // After a failure the painting stays, to try again. When the kept lesion was changed or deleted
    // elsewhere, the next save makes it a lesion of its own: neither version is lost.
    const asNew = (d: LesionDraft): LesionDraft => (gone ? { ...d, maskId: null, revision: 0 } : d)
    change(key, (now) => saved ? NOTHING : { ...now, saving: false, changed: true, draft: asNew(now.draft), past: now.past.map(asNew) })
  }, [id, key, mutate])

  // A save started before this page was opened again: its result is not in the list read meanwhile.
  const wasSaving = useRef(false)
  useEffect(() => {
    if (wasSaving.current && !saving && !savedHere.current) reload()
    if (!saving) savedHere.current = false
    wasSaving.current = saving
  }, [saving, reload])

  const remove = useCallback(async (maskId: string) => { if (id) await mutate(() => deleteLesionMask(id, maskId)) }, [id, mutate])

  return {
    masks,
    failure,
    reload,
    remove,
    draft,
    dirty: isDirty(painting),
    canUndo: past.length > 0,
    saving,
    paint,
    undo,
    rename,
    discard,
    edit,
    save,
  }
}

export type LesionPainter = ReturnType<typeof useLesionMasks>
