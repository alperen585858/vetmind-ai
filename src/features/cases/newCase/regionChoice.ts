import type { BackendAnatomicalRegion, DicomUploadResponse } from '../../../shared/types'

/** Regions the analysis accepts (`_ROUTABLE_REGIONS` in dicom_service.py). */
export const ANALYSIS_REGIONS = ['BRAIN', 'CERVICAL', 'THORAX', 'THORACOLUMBAR'] as const satisfies readonly BackendAnatomicalRegion[]

/** The vet's region; empty until one is chosen. */
export type RegionChoice = BackendAnatomicalRegion | ''

/** The suggested region when the analysis can use it, otherwise empty: a region is never guessed. */
export function usableRegion(region: BackendAnatomicalRegion): RegionChoice {
  return (ANALYSIS_REGIONS as readonly string[]).includes(region) ? region : ''
}

/** True when DICOM gave no usable region, so there is no suggestion to accept. */
export function regionUnclear(preview: DicomUploadResponse | null): boolean {
  return Boolean(preview && !preview.blocked && preview.classification && !usableRegion(preview.classification.suggested_anatomical_region))
}
