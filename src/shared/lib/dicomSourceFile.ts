/**
 * In-memory provenance for decoded previews. A filename is not a file identity: each
 * series may contain IM000001.dcm. Weak keys let removed previews/files be collected;
 * no binary file object is added to serialised reports or cached preview metadata.
 */
const sourceFiles = new WeakMap<object, File>()

export function rememberDicomSource(preview: object, file: File): void {
  sourceFiles.set(preview, file)
}

export function dicomSourceFileOf(preview: object): File | undefined {
  return sourceFiles.get(preview)
}
