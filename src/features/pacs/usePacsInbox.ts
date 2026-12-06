import { useCallback, useEffect, useState } from 'react'
import { listPacsInbox } from '../../shared/api'
import type { PacsInboxItem } from '../../shared/types'

const REFRESH_MS = 60_000

// One shared copy, so the menu badge, the dashboard card and the page always agree.
let current: PacsInboxItem[] | null = null
const listeners = new Set<(items: PacsInboxItem[] | null) => void>()

function publish(items: PacsInboxItem[]) {
  current = items
  listeners.forEach((fn) => fn(items))
}

function reload() {
  void listPacsInbox()
    .then(publish)
    .catch(() => publish(current ?? []))
}

/** Studies waiting in the PACS inbox, refreshed every minute. `null` while loading. */
export function usePacsInbox(enabled = true) {
  const [items, setItems] = useState<PacsInboxItem[] | null>(current)

  useEffect(() => {
    if (!enabled) return
    listeners.add(setItems)
    reload()
    const timer = window.setInterval(reload, REFRESH_MS)
    return () => {
      listeners.delete(setItems)
      window.clearInterval(timer)
    }
  }, [enabled])

  const remove = useCallback((ingestId: string) => {
    publish((current ?? []).filter((i) => i.ingest_id !== ingestId))
  }, [])

  return { items: enabled ? items : null, reload, remove }
}
