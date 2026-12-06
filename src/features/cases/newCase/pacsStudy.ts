import type { DicomIngestionRecord, DicomUploadResponse, Species } from '../../../shared/types'

/** Backend species of a PACS study → the form's species. */
export function pacsSpecies(species: string): Species {
  if (species === 'canine') return 'Köpek'
  if (species === 'feline') return 'Kedi'
  return 'Diğer'
}

/** A stored PACS study in the shape the form uses for an upload preview. */
export function pacsIngestionToPreview(record: DicomIngestionRecord): DicomUploadResponse {
  return {
    ingest_id: record.ingest_id,
    blocked: record.blocked,
    block_reason: record.block_reason ?? null,
    issues: record.issues ?? [],
    study: record.study,
    classification: record.classification,
    quarantine_dir: record.quarantine_dir ?? null,
    quarantined_file_count: record.quarantined_files?.length ?? 0,
    note: '',
  }
}
