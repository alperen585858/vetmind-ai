import { request } from './client'

/** #347: a finished measurement or arrow a reader kept on a slice (radiologists only). */
export type ViewerMarkKind = 'distance' | 'angle' | 'vhs' | 'cord' | 'arrow' | 'key'

export interface ViewerMarkInput {
  kind: ViewerMarkKind
  sop_instance_uid: string
  frame_index: number
  /** Native pixels of the slice; empty for a key image (#411). */
  points: { x: number; y: number }[]
  value: number | null
  unit: 'mm' | 'deg' | 'vhs' | 'ratio' | null
  label: string
  color?: 'yellow' | 'cyan' | 'red' | null
}

export interface ViewerMark extends ViewerMarkInput {
  mark_id: string
  author_subject: string
  created_at: string
}

const marksPath = (caseId: string) => `/cases/${encodeURIComponent(caseId)}/marks`

export async function listViewerMarks(caseId: string, opts?: { signal?: AbortSignal }): Promise<ViewerMark[]> {
  return request(marksPath(caseId), { signal: opts?.signal })
}

export async function addViewerMark(caseId: string, mark: ViewerMarkInput): Promise<ViewerMark[]> {
  return request(marksPath(caseId), { method: 'POST', body: JSON.stringify(mark) })
}

export async function deleteViewerMark(caseId: string, markId: string): Promise<ViewerMark[]> {
  return request(`${marksPath(caseId)}/${encodeURIComponent(markId)}`, { method: 'DELETE' })
}
