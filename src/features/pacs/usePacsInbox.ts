import { useSyncExternalStore } from 'react'
import { listPacsInbox } from '../../shared/api'
import type { PacsInboxItem } from '../../shared/types'

const REFRESH_MS = 60_000

interface InboxSnapshot {
  items: PacsInboxItem[] | null
  failed: boolean
}

const initial: InboxSnapshot = { items: null, failed: false }
let current = initial
let requestId = 0
let pending = false
let timer: number | undefined
const listeners = new Set<() => void>()

function publish(snapshot: InboxSnapshot) {
  current = snapshot
  listeners.forEach((notify) => notify())
}

async function reload() {
  if (pending) return
  const id = ++requestId
  pending = true
  try {
    const items = await listPacsInbox()
    if (id === requestId) publish({ items, failed: false })
  } catch {
    if (id === requestId) publish({ items: current.items, failed: true })
  } finally {
    if (id === requestId) pending = false
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  if (listeners.size === 1) timer = window.setInterval(reload, REFRESH_MS)
  void reload()
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0) {
      window.clearInterval(timer)
      requestId++
      pending = false
      current = initial
    }
  }
}

function remove(ingestId: string) {
  if (!current.items) return
  // A refresh started before dismissal may still include the removed study.
  requestId++
  pending = false
  publish({ ...current, items: current.items.filter((item) => item.ingest_id !== ingestId) })
}

const getSnapshot = () => current
const getInitial = () => initial
const skip = () => () => {}

/** Share the last successful list and refresh status across the clinic's inbox views. */
export function usePacsInbox(enabled = true) {
  const snapshot = useSyncExternalStore(enabled ? subscribe : skip, enabled ? getSnapshot : getInitial, getInitial)
  return { ...snapshot, reload, remove }
}
