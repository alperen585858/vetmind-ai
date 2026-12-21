import type { BackendEvidenceReference } from '../types/findings'

/**
 * Whether a mark can become a figure in the report: it already has a drawn overlay, or a box on
 * a known slice the server can draw. A mark with neither has no place on the image, so the PDF
 * would show nothing for it.
 */
export function canBeReportFigure(ev: Pick<BackendEvidenceReference, 'overlay_ref' | 'bbox' | 'sop_instance_uid'>): boolean {
  return Boolean(ev.overlay_ref) || Boolean(ev.bbox && ev.sop_instance_uid)
}
