import { request } from './client'

/** One slice of a painted lesion: runs (start, length …) over the slice's own pixels, row by row. */
export interface LesionMaskSlice {
  sop_instance_uid: string
  frame_index: number
  rows: number
  columns: number
  runs: number[]
}

/** Why the server gives no volume (`lesions.problem.*`). */
export type VolumeProblem =
  | 'missing_geometry'
  | 'multi_frame'
  | 'mixed_geometry'
  | 'repeated_position'
  | 'single_slice'
  | 'skipped_slice'
  | 'irregular_spacing'

export interface LesionMaskInput {
  label: string
  slices: LesionMaskSlice[]
}

/** A lesion a radiologist painted on an MR/CT series; volume comes from the DICOM geometry. */
export interface LesionMask extends LesionMaskInput {
  mask_id: string
  series_instance_uid: string
  author_subject: string
  revision: number
  created_at: string
  updated_at: string
  voxel_count: number
  volume_mm3: number | null
  volume_problem: VolumeProblem | null
  center_mm: [number, number, number] | null
}

const path = (caseId: string, maskId?: string) =>
  `/cases/${encodeURIComponent(caseId)}/lesion-masks${maskId ? `/${encodeURIComponent(maskId)}` : ''}`

export async function listLesionMasks(caseId: string, opts?: { signal?: AbortSignal }): Promise<LesionMask[]> {
  return request(path(caseId), { signal: opts?.signal })
}

export async function addLesionMask(caseId: string, mask: LesionMaskInput): Promise<LesionMask[]> {
  return request(path(caseId), { method: 'POST', body: JSON.stringify(mask) })
}

/** `revision`: the one this edit started from; the server refuses an older one. */
export async function updateLesionMask(
  caseId: string,
  maskId: string,
  mask: LesionMaskInput & { revision: number },
): Promise<LesionMask[]> {
  return request(path(caseId, maskId), { method: 'PUT', body: JSON.stringify(mask) })
}

export async function deleteLesionMask(caseId: string, maskId: string): Promise<LesionMask[]> {
  return request(path(caseId, maskId), { method: 'DELETE' })
}
