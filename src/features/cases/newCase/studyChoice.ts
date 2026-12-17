import type { BackendAnatomicalRegion, BackendModality, DicomUploadResponse } from '../../../shared/types'

/** What the analysis accepts (`_ROUTABLE_REGIONS` and `_ROUTABLE_MODALITIES` in dicom_service.py). */
export const ANALYSIS_REGIONS = ['BRAIN', 'CERVICAL', 'THORAX', 'THORACOLUMBAR'] as const satisfies readonly BackendAnatomicalRegion[]
export const ANALYSIS_MODALITIES = ['MR', 'CT', 'XR'] as const satisfies readonly BackendModality[]

/** The vet's choice; empty until one is made. */
export type RegionChoice = BackendAnatomicalRegion | ''
export type ModalityChoice = BackendModality | ''

/** The suggested value when the analysis can use it, otherwise empty: nothing is guessed for the vet. */
export function usableRegion(region: BackendAnatomicalRegion): RegionChoice {
  return (ANALYSIS_REGIONS as readonly string[]).includes(region) ? region : ''
}
export function usableModality(modality: BackendModality): ModalityChoice {
  return (ANALYSIS_MODALITIES as readonly string[]).includes(modality) ? modality : ''
}

/** Which parts of the suggestion the analysis cannot use; then there is no suggestion to accept. */
export function unclearParts(preview: DicomUploadResponse | null): { modality: boolean; region: boolean } {
  const c = preview && !preview.blocked ? preview.classification : null
  return {
    modality: Boolean(c && !usableModality(c.suggested_modality)),
    region: Boolean(c && !usableRegion(c.suggested_anatomical_region)),
  }
}

/** The text asking for the first choice still missing, or null when the study can be sent. */
export function missingChoice(
  preview: DicomUploadResponse | null,
  choice: { modality: ModalityChoice; region: RegionChoice },
): 'newCase.modalityRequired' | 'newCase.regionRequired' | null {
  const unclear = unclearParts(preview)
  if (!unclear.modality && !unclear.region) return null
  if (!choice.modality) return 'newCase.modalityRequired'
  return choice.region ? null : 'newCase.regionRequired'
}
