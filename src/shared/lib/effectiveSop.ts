/**
 * SOP UID the case uses for a downloaded DICOM file. Ingest gives a slice whose SOP UID
 * collides with another slice a new UID but leaves the bytes as they were, so the viewer must
 * use the case's UID for annotations and report figures to point at this slice (#217).
 * Kept apart from dicomPreview so the API layer does not pull the DICOM decoder in.
 */
const effectiveSops = new WeakMap<File, string>()

export function setEffectiveSop(file: File, sop: string): void {
  effectiveSops.set(file, sop)
}

export function effectiveSopOf(file: File): string | undefined {
  return effectiveSops.get(file)
}
