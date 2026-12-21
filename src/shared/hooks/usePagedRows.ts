import { useCallback, useEffect, useRef, useState } from 'react'

export type RowPage<T> = { items: T[]; total: number }
export type PageRequest = { limit: number; offset?: number; signal?: AbortSignal }
export type PageFetcher<T> = (page: PageRequest) => Promise<RowPage<T>>

export type PagedRows<T> = {
  rows: T[]
  total: number
  remaining: number
  loading: boolean
  loadingMore: boolean
  error: string | null
  loadMore: () => void
  reload: () => void
}

type QueryState<T> = Omit<PagedRows<T>, 'loadMore' | 'reload'> & { key: string | null }
type ActiveQuery = {
  key: string
  controller: AbortController
  offset: number
  total: number
  initialPending: boolean
  morePending: boolean
}

const initial = <T,>(key: string | null): QueryState<T> => ({
  key, rows: [], total: 0, remaining: 0, loading: key !== null, loadingMore: false, error: null,
})

/** Keep paging, cancellation and offset tied to the current query, not the row count. */
export function usePagedRows<T extends { id: string }>(
  key: string | null,
  fetchPage: PageFetcher<T>,
  pageSize: number,
): PagedRows<T> {
  const [state, setState] = useState<QueryState<T>>(() => initial(key))
  const [nonce, setNonce] = useState(0)
  const active = useRef<ActiveQuery | null>(null)
  const fetchRef = useRef(fetchPage)
  fetchRef.current = fetchPage

  useEffect(() => {
    if (key === null) {
      active.current = null
      setState(initial<T>(key))
      return
    }
    const request: ActiveQuery = {
      key, controller: new AbortController(), offset: 0, total: 0,
      initialPending: true, morePending: false,
    }
    active.current = request
    const live = () => active.current === request && !request.controller.signal.aborted
    setState((prev) => prev.key === key
      ? { ...prev, loading: true, loadingMore: false, error: null }
      : initial<T>(key))
    void (async () => {
      try {
        const page = await fetchRef.current({ limit: pageSize, signal: request.controller.signal })
        if (!live()) return
        request.offset = page.items.length
        request.total = page.total
        setState({ key, rows: uniqueRows([], page.items), total: page.total, remaining: Math.max(0, page.total - request.offset), loading: false, loadingMore: false, error: null })
      } catch (err) {
        if (live()) setState((prev) => ({ ...prev, loading: false, error: errorMessage(err) }))
      } finally {
        request.initialPending = false
      }
    })()
    return () => request.controller.abort()
  }, [key, nonce, pageSize])

  const loadMore = useCallback(() => {
    const request = active.current
    if (!request || request.key !== key || request.controller.signal.aborted
      || request.initialPending || request.morePending || request.offset >= request.total) return
    request.morePending = true
    const live = () => active.current === request && !request.controller.signal.aborted
    setState((prev) => ({ ...prev, loadingMore: true, error: null }))
    void (async () => {
      try {
        const page = await fetchRef.current({ limit: pageSize, offset: request.offset, signal: request.controller.signal })
        if (!live()) return
        if (!page.items.length && request.offset < page.total) throw new Error('The server returned an incomplete page')
        request.offset += page.items.length
        request.total = page.total
        setState((prev) => ({ ...prev, rows: uniqueRows(prev.rows, page.items), total: page.total, remaining: Math.max(0, page.total - request.offset) }))
      } catch (err) {
        if (live()) setState((prev) => ({ ...prev, error: errorMessage(err) }))
      } finally {
        request.morePending = false
        if (live()) setState((prev) => ({ ...prev, loadingMore: false }))
      }
    })()
  }, [key, pageSize])

  const reload = useCallback(() => {
    active.current?.controller.abort()
    setNonce((n) => n + 1)
  }, [])
  const visible = state.key === key ? state : initial<T>(key)
  return { ...visible, loadMore, reload }
}

function uniqueRows<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  const seen = new Set(previous.map((row) => row.id))
  return [...previous, ...incoming.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })]
}

const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err)
