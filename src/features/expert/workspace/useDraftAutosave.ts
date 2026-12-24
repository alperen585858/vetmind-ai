import { useEffect, useRef } from 'react'

/** How long typing must pause before the draft saves itself. */
export const AUTOSAVE_DELAY_MS = 4000
/** How often a save that failed because the server was away is tried again. */
export const AUTOSAVE_RETRY_MS = 15000

/**
 * Saves unsaved report text by itself: after a pause in typing, and once more when the
 * workspace is left or switches to another case (the request finishes in the background).
 * With `retry` it also tries again every `AUTOSAVE_RETRY_MS` and when the network comes back.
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
  /** The last save failed for a reason that passes by itself (`isOutage`). */
  retry?: boolean
  delayMs?: number
}) {
  const { identity, dirty, editKey, save, retry = false, delayMs = AUTOSAVE_DELAY_MS } = opts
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
    if (!dirty || !retry) return
    let running = false
    const again = () => {
      // A request that hangs must not pile up more behind it.
      if (running) return
      running = true
      void saveRef.current().finally(() => {
        running = false
      })
    }
    const id = window.setInterval(again, AUTOSAVE_RETRY_MS)
    window.addEventListener('online', again)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('online', again)
    }
  }, [dirty, retry])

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
