import { useCallback, useEffect, useRef, useState } from 'react'

export type RowPage<T> = { items: T[]; total: number }
export type PageRequest = { limit: number; offset?: number; signal?: AbortSignal }
export type PageFetcher<T> = (page: PageRequest) => Promise<RowPage<T>>

export type PagedRows<T> = {
  rows: T[]
  total: number
  loading: boolean
  loadingMore: boolean
  error: string | null
  loadMore: () => void
  reload: () => void
}

/**
 * One page of a server list, more on request. ``key`` names the query: a new key loads the
 * first page again, ``null`` shows nothing. A failed request keeps ``error`` set and leaves
 * the rows already shown, so the screen shows the error and a retry instead of an empty list.
 */
export function usePagedRows<T extends { id: string }>(
  key: string | null,
  fetchPage: PageFetcher<T>,
  pageSize: number,
): PagedRows<T> {
  const [rows, setRows] = useState<T[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const gen = useRef(0)
  const ctrl = useRef<AbortController | null>(null)
  // The fetcher closes over the query ``key`` names; keep the latest without re-running.
  const fetchRef = useRef(fetchPage)
  fetchRef.current = fetchPage

  useEffect(() => {
    const mine = ++gen.current
    ctrl.current?.abort()
    if (key === null) {
      setRows([])
      setTotal(0)
      setError(null)
      setLoading(false)
      return
    }
    const c = new AbortController()
    ctrl.current = c
    setLoading(true)
    setError(null)
    fetchRef
      .current({ limit: pageSize, signal: c.signal })
      .then((page) => {
        if (mine !== gen.current) return
        setRows(page.items)
        setTotal(page.total)
      })
      .catch((err: unknown) => {
        if (mine !== gen.current || c.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (mine === gen.current) setLoading(false)
      })
    return () => c.abort()
  }, [key, nonce, pageSize])

  const loadMore = useCallback(() => {
    if (key === null || loadingMore) return
    const mine = gen.current
    setLoadingMore(true)
    setError(null)
    fetchRef
      .current({ limit: pageSize, offset: rows.length })
      .then((page) => {
        if (mine !== gen.current) return
        setRows((prev) => {
          const seen = new Set(prev.map((r) => r.id))
          return [...prev, ...page.items.filter((r) => !seen.has(r.id))]
        })
        setTotal(page.total)
      })
      .catch((err: unknown) => {
        if (mine === gen.current) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (mine === gen.current) setLoadingMore(false)
      })
  }, [key, rows.length, loadingMore, pageSize])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { rows, total, loading, loadingMore, error, loadMore, reload }
}
