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
    listViewerMarks(id, { signal: c.signal })
      .then((rows) => {
        if (current()) setState({ caseId: id, marks: rows, failure: null })
      })
      .catch((error: unknown) => {
        if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty(id)), failure: { kind: 'load', error } }))
      })
    return () => c.abort()
  }, [id, tick])

  const mutate = useCallback(async (action: () => Promise<ViewerMark[]>) => {
    if (!id) return
    const revision = epoch.current
    const version = ++mutation.current
    const current = () => epoch.current === revision && mutation.current === version
    try {
      const rows = await action()
      if (current()) setState({ caseId: id, marks: rows, failure: null })
    } catch (error) {
      if (current()) setState((prev) => ({ ...(prev.caseId === id ? prev : empty(id)), failure: { kind: 'save', error } }))
    }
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
