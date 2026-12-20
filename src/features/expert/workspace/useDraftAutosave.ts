import { useEffect, useRef } from 'react'

/** How long typing must pause before the draft saves itself. */
export const AUTOSAVE_DELAY_MS = 4000

/**
 * Saves unsaved report text by itself: after a pause in typing, and once more when the
 * workspace is left or switches to another case (the request finishes in the background).
 * Closing or reloading the tab with unsaved text asks the browser to confirm first.
 *
 * `save` must carry its own case and text: the refs below are updated in an effect, so on
 * a case switch the cleanup still calls the previous case's save with that case's text.
 */
export function useDraftAutosave(opts: {
  /** The case being edited; a change flushes the previous case's unsaved text. */
  identity: string
  dirty: boolean
  /** Changes on every edit, so each edit restarts the pause. */
  editKey: unknown
  save: () => Promise<unknown>
  delayMs?: number
}) {
  const { identity, dirty, editKey, save, delayMs = AUTOSAVE_DELAY_MS } = opts
  const saveRef = useRef(save)
  const pendingRef = useRef(false)
  useEffect(() => {
    saveRef.current = save
    pendingRef.current = dirty
  })

  useEffect(() => {
    if (!dirty) return
    const id = window.setTimeout(() => void saveRef.current(), delayMs)
    return () => window.clearTimeout(id)
  }, [dirty, editKey, delayMs])

  useEffect(() => {
    return () => {
      if (pendingRef.current) {
        pendingRef.current = false
        void saveRef.current()
      }
    }
  }, [identity])

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!pendingRef.current) return
      e.preventDefault()
      // Older browsers need returnValue set to show the prompt. Some runtimes (Node 22.15,
      // which package.json allows) make it read-only; preventDefault already asks there.
      try {
        e.returnValue = ''
      } catch {
        /* read-only returnValue */
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])
}
