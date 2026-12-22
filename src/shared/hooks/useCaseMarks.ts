import { useCallback } from 'react'
import { addViewerMark, deleteViewerMark, listViewerMarks, type ViewerMarkInput } from '../api/marks'
import { useCaseRecords } from './useCaseRecords'

/** #347: the measurements, arrows and key images kept on one case. */
export function useCaseMarks(caseId: string | null | undefined) {
  const id = caseId ?? null
  const { rows: marks, failure, mutate, reload } = useCaseRecords(id, listViewerMarks)
  const add = useCallback(
    async (mark: ViewerMarkInput) => { if (id) await mutate(() => addViewerMark(id, mark)) },
    [id, mutate],
  )
  const remove = useCallback(
    async (markId: string) => { if (id) await mutate(() => deleteViewerMark(id, markId)) },
    [id, mutate],
  )
  return { marks, failure, add, remove, reload }
}
