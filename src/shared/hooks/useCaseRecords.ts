import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export type CaseRecordsError = { kind: 'load' | 'save'; error: unknown }
type Snapshot<T> = { caseId: string | null; rows: T[]; failure: CaseRecordsError | null }
const empty = <T,>(caseId: string | null): Snapshot<T> => ({ caseId, rows: [], failure: null })

/**
 * A list kept on one case, where every write answers with the whole list (#347: marks, painted
 * lesions). Rows are scoped to the case; a failed refresh retains only that case's rows.
 */
export function useCaseRecords<T>(
  caseId: string | null | undefined,
  list: (caseId: string, opts: { signal: AbortSignal }) => Promise<T[]>,
) {
  const id = caseId ?? null
  const [state, setState] = useState<Snapshot<T>>(() => empty(id))
  const [tick, setTick] = useState(0)
  const epoch = useRef(0)
  const mutation = useRef(0)
  const queues = useRef(new Map<string, Promise<unknown>>())

  // Invalidate outstanding reads/writes when the case changes, including A -> B -> A.
  useLayoutEffect(() => {
    epoch.current += 1
    setState((prev) => prev.caseId === id ? prev : empty(id))
    return () => { epoch.current += 1 }
  }, [id])

  useEffect(() => {
    if (!id) return
    const c = new AbortController()
    const revision = epoch.current
    const version = mutation.current
    const current = () => !c.signal.aborted && epoch.current === revision && mutation.current === version
    void (async () => {
      try {
        // A refresh requested during a write must read the server after that write, not
        // overwrite a successful mutation with an older snapshot. The same applies when
        // returning to case A while its previous save is still in flight.
        const pending = queues.current.get(id)
        if (pending) await pending
        if (!current()) return
        const rows = await list(id, { signal: c.signal })
        if (current()) setState({ caseId: id, rows, failure: null })
      } catch (error: unknown) {
        if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty<T>(id)), failure: { kind: 'load', error } }))
      }
    })()
    return () => c.abort()
  }, [id, tick, list])

  /** Resolves to whether the server took the write. */
  const mutate = useCallback(async (action: () => Promise<T[]>): Promise<boolean> => {
    if (!id) return false
    const revision = epoch.current
    mutation.current += 1
    const current = () => epoch.current === revision
    // Serialize writes to the same record: their responses contain whole lists, and
    // applying them out of order can resurrect a deleted mark. Different cases do not
    // block each other. Keep queued user actions bound to the case they targeted.
    const before = queues.current.get(id) ?? Promise.resolve()
    const work = before.then(async () => {
      try {
        const rows = await action()
        if (current()) setState({ caseId: id, rows, failure: null })
        return true
      } catch (error) {
        if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty<T>(id)), failure: { kind: 'save', error } }))
        return false
      }
    })
    queues.current.set(id, work)
    const saved = await work
    if (queues.current.get(id) === work) queues.current.delete(id)
    return saved
  }, [id])

  const reload = useCallback(() => setTick((n) => n + 1), [])
  const { rows, failure } = state.caseId === id ? state : empty<T>(id)
  return { rows, failure, mutate, reload }
}
