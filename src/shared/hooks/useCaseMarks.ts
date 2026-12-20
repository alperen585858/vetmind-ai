import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { addViewerMark, deleteViewerMark, listViewerMarks, type ViewerMark, type ViewerMarkInput } from '../api/marks'

export type CaseMarksError = { kind: 'load' | 'save'; error: unknown }
type Snapshot = { caseId: string | null; marks: ViewerMark[]; failure: CaseMarksError | null }
const empty = (caseId: string | null): Snapshot => ({ caseId, marks: [], failure: null })

/** #347: saved marks are scoped to one case. Failed refreshes retain only that case's marks. */
export function useCaseMarks(caseId: string | null | undefined) {
  const id = caseId ?? null
  const [state, setState] = useState<Snapshot>(() => empty(id))
  const [tick, setTick] = useState(0)
  const epoch = useRef(0)
  const mutation = useRef(0)
  const queues = useRef(new Map<string, Promise<void>>())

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
        const rows = await listViewerMarks(id, { signal: c.signal })
        if (current()) setState({ caseId: id, marks: rows, failure: null })
      } catch (error: unknown) {
        if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty(id)), failure: { kind: 'load', error } }))
      }
    })()
    return () => c.abort()
  }, [id, tick])

  const mutate = useCallback(async (action: () => Promise<ViewerMark[]>) => {
    if (!id) return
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
        if (current()) setState({ caseId: id, marks: rows, failure: null })
      } catch (error) {
        if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty(id)), failure: { kind: 'save', error } }))
      }
    })
    queues.current.set(id, work)
    await work
    if (queues.current.get(id) === work) queues.current.delete(id)
  }, [id])

  const add = useCallback(
    async (mark: ViewerMarkInput) => { if (id) await mutate(() => addViewerMark(id, mark)) },
    [id, mutate],
  )
  const remove = useCallback(
    async (markId: string) => { if (id) await mutate(() => deleteViewerMark(id, markId)) },
    [id, mutate],
  )

  const reload = useCallback(() => setTick((n) => n + 1), [])
  const { marks, failure } = state.caseId === id ? state : empty(id)
  return { marks, failure, add, remove, reload }
}
