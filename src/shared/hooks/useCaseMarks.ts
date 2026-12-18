import { useCallback, useEffect, useState } from 'react'
import { addViewerMark, deleteViewerMark, listViewerMarks, type ViewerMark, type ViewerMarkInput } from '../api/marks'

export type CaseMarksError = { kind: 'load' | 'save'; error: unknown }

/**
 * #347: the case's kept measurements, read from the server and changed there, so they are the
 * same after a reload or on another device. A failed load keeps what was shown and can retry.
 */
export function useCaseMarks(caseId: string | null | undefined) {
  const [marks, setMarks] = useState<ViewerMark[]>([])
  const [failure, setFailure] = useState<CaseMarksError | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!caseId) {
      setMarks([])
      return
    }
    const c = new AbortController()
    listViewerMarks(caseId, { signal: c.signal })
      .then((rows) => {
        setMarks(rows)
        setFailure(null)
      })
      .catch((error: unknown) => {
        if (!c.signal.aborted) setFailure({ kind: 'load', error })
      })
    return () => c.abort()
  }, [caseId, tick])

  const add = useCallback(
    async (mark: ViewerMarkInput) => {
      if (!caseId) return
      try {
        setMarks(await addViewerMark(caseId, mark))
        setFailure(null)
      } catch (error) {
        setFailure({ kind: 'save', error })
      }
    },
    [caseId],
  )

  const remove = useCallback(
    async (markId: string) => {
      if (!caseId) return
      try {
        setMarks(await deleteViewerMark(caseId, markId))
        setFailure(null)
      } catch (error) {
        setFailure({ kind: 'save', error })
      }
    },
    [caseId],
  )

  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { marks, failure, add, remove, reload }
}
