/**
 * Collect DICOM-like files from FileList or dragged folders (webkit directory API).
 * Client-side limits mirror backend soft caps; Part-10 sniff rejects obvious non-DICOM.
 */

const DICOM_EXT = /\.(dcm|dicom|img|ima)$/i
// PACS exports may use the dotted SOP Instance UID as the whole filename.
const DICOM_UID_NAME = /^[0-9]+(?:\.[0-9]+)+$/
const SKIP_NAMES = /^(thumbs\.db|\.ds_store|desktop\.ini)$/i

/** Max files sent to backend / kept in session (matches backend soft limit). */
export const MAX_DICOM_FILES = 1000

/** Max bytes per file (matches backend `_MAX_FILE_BYTES`). */
export const MAX_DICOM_FILE_BYTES = 64 * 1024 * 1024

/** Aggregate upload budget (matches backend `_MAX_TOTAL_BYTES`). #125: a real MR/CT study fits. */
export const MAX_DICOM_TOTAL_BYTES = 512 * 1024 * 1024

export { MAX_VIEWER_FRAMES } from './dicomLimits'

export type FileRejectReason =
  | 'empty'
  | 'oversized_file'
  | 'oversized_total'
  | 'too_many'
  | 'not_dicom'
  | 'duplicate'

export type RejectedFile = {
  name: string
  reason: FileRejectReason
  detail?: string
  /** How many files this entry stands for (grouped heuristic rejections); 1 when absent. */
  count?: number
  /** File names behind a grouped entry (system files such as .DS_Store left out). */
  names?: string[]
}

export type SelectionValidation = {
  accepted: File[]
  rejected: RejectedFile[]
  truncated: number
  totalBytes: number
}

export function isLikelyDicomFile(file: File): boolean {
  if (SKIP_NAMES.test(file.name)) return false
  if (file.size <= 0) return false
  const type = (file.type || '').toLowerCase()
  if (type.includes('dicom') || type === 'application/octet-stream') {
    if (DICOM_EXT.test(file.name) || !file.name.includes('.')) return true
  }
  if (DICOM_EXT.test(file.name) || DICOM_UID_NAME.test(file.name)) return true
  // Many PACS exports use numeric names with no extension.
  if (!file.name.includes('.') && file.size > 128) return true
  return false
}

export function fileIdentityKey(file: File): string {
  return `${file.webkitRelativePath || file.name}:${file.size}:${file.lastModified}`
}

export function filterDicomFiles(files: File[]): File[] {
  const seen = new Set<string>()
  const out: File[] = []
  for (const file of files) {
    if (!isLikelyDicomFile(file)) continue
    const key = fileIdentityKey(file)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(file)
  }
  return sortByPath(out)
}

function sortByPath(files: File[]): File[] {
  return files.sort((a, b) => {
    const pa = a.webkitRelativePath || a.name
    const pb = b.webkitRelativePath || b.name
    return pa.localeCompare(pb, undefined, { numeric: true })
  })
}

export function capFiles(files: File[], max = MAX_DICOM_FILES): { files: File[]; truncated: number } {
  if (files.length <= max) return { files, truncated: 0 }
  return { files: files.slice(0, max), truncated: files.length - max }
}

/** Part-10 magic: bytes 128–131 === "DICM". */
export async function sniffDicomPart10(file: File): Promise<boolean> {
  if (file.size < 132) return false
  try {
    const buf = await file.slice(128, 132).arrayBuffer()
    const bytes = new Uint8Array(buf)
    return bytes[0] === 0x44 && bytes[1] === 0x49 && bytes[2] === 0x43 && bytes[3] === 0x4d
  } catch {
    return false
  }
}

/** Check limits before reading, but only reserve space once a file passes. */
function prepareSelection(incoming: File[], existing: File[]) {
  const rejected: RejectedFile[] = []
  const existingKeys = new Set(existing.map(fileIdentityKey))
  const accepted: File[] = [...existing]
  let totalBytes = existing.reduce((n, f) => n + f.size, 0)
  let truncated = 0

  // Report empty files before the heuristic removes them; otherwise an empty
  // .dcm is misleadingly labelled an unsupported format. Hidden sidecars stay silent.
  const nonempty = incoming.filter((file) => {
    if (file.size > 0) return true
    if (!SKIP_NAMES.test(file.name)) rejected.push({ name: file.name, reason: 'empty' })
    return false
  })
  // Deduplicate only against accepted files, after the signature check.
  const filtered = sortByPath(nonempty.filter(isLikelyDicomFile))
  const heuristicRejected = nonempty.length - filtered.length
  if (heuristicRejected > 0) {
    const kept = new Set(filtered)
    rejected.push({
      name: `(${heuristicRejected} dosya)`,
      reason: 'not_dicom',
      detail: 'Uzantı / tip filtresine uymadı',
      count: heuristicRejected,
      names: nonempty.filter((f) => !kept.has(f) && !SKIP_NAMES.test(f.name)).map((f) => f.name),
    })
  }

  function eligible(file: File): boolean {
    let reason: FileRejectReason
    if (file.size > MAX_DICOM_FILE_BYTES) reason = 'oversized_file'
    else if (existingKeys.has(fileIdentityKey(file))) reason = 'duplicate'
    else if (accepted.length >= MAX_DICOM_FILES) {
      truncated += 1
      reason = 'too_many'
    } else if (totalBytes + file.size > MAX_DICOM_TOTAL_BYTES) reason = 'oversized_total'
    else return true

    const entry: RejectedFile = { name: file.name, reason }
    if (reason === 'oversized_file') entry.detail = `En fazla ${MAX_DICOM_FILE_BYTES} bayt`
    if (reason === 'oversized_total') entry.detail = `Toplam bütçe ${MAX_DICOM_TOTAL_BYTES} bayt`
    rejected.push(entry)
    return false
  }

  function accept(file: File) {
    accepted.push(file)
    existingKeys.add(fileIdentityKey(file))
    totalBytes += file.size
  }

  const result = () => ({ accepted, rejected, truncated, totalBytes })
  return { filtered, eligible, accept, rejected, result }
}

/**
 * Synchronous budget/heuristic checks (no I/O).
 * Use {@link validateDicomSelectionAsync} for Part-10 sniffing before upload.
 */
export function validateDicomSelectionSync(
  incoming: File[],
  existing: File[] = [],
): SelectionValidation {
  const selection = prepareSelection(incoming, existing)
  for (const file of selection.filtered) {
    if (selection.eligible(file)) selection.accept(file)
  }
  return selection.result()
}

/** Async Part-10 sniff for newly added files; keeps already-accepted files. */
export async function validateDicomSelectionAsync(
  incoming: File[],
  existing: File[] = [],
  opts?: { signal?: AbortSignal; sniff?: boolean },
): Promise<SelectionValidation> {
  if (opts?.sniff === false) return validateDicomSelectionSync(incoming, existing)
  const selection = prepareSelection(incoming, existing)
  for (const file of selection.filtered) {
    if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (!selection.eligible(file)) continue
    const ok = await sniffDicomPart10(file)
    if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (ok) selection.accept(file)
    else selection.rejected.push({
      name: file.name,
      reason: 'not_dicom',
      detail: 'DICOM Part-10 imzası (DICM) bulunamadı',
    })
  }
  return selection.result()
}

type DirReader = {
  readEntries: (
    ok: (entries: FileSystemEntryLike[]) => void,
    err?: (e: Error) => void,
  ) => void
}

type FileSystemEntryLike = {
  isFile: boolean
  isDirectory: boolean
  name: string
  /** Path from the drop root, e.g. "/Study/T1/IM1.dcm". */
  fullPath?: string
  file?: (ok: (f: File) => void, err?: (e: Error) => void) => void
  createReader?: () => DirReader
}

function readAllDirectoryEntries(reader: DirReader): Promise<FileSystemEntryLike[]> {
  const acc: FileSystemEntryLike[] = []
  return new Promise((resolve, reject) => {
    const readBatch = () => {
      reader.readEntries(
        (batch: FileSystemEntryLike[]) => {
          if (!batch.length) {
            resolve(acc)
            return
          }
          acc.push(...batch)
          readBatch()
        },
        (err: Error) => reject(err),
      )
    }
    readBatch()
  })
}

/**
 * Files read from a dropped directory have an empty `webkitRelativePath`, unlike
 * the folder picker. Restore it from the entry path so same-named files in
 * different series folders keep distinct identities (dedupe, display, removal).
 */
function withRelativePath(file: File, fullPath: string | undefined): File {
  const rel = (fullPath ?? '').replace(/^\/+/, '')
  if (!rel.includes('/') || file.webkitRelativePath) return file
  try {
    Object.defineProperty(file, 'webkitRelativePath', { value: rel, configurable: true })
  } catch {
    // Non-configurable in some engines; the bare name is still a usable fallback.
  }
  return file
}

async function walkEntry(entry: FileSystemEntryLike, out: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file!(resolve, reject)
    })
    out.push(withRelativePath(file, entry.fullPath))
    return
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader()
    const children = await readAllDirectoryEntries(reader)
    for (const child of children) {
      await walkEntry(child, out)
    }
  }
}

/**
 * Snapshot a drop synchronously, then read it. Directory entries must be taken
 * inside the drop event: the DataTransfer is emptied once the handler returns.
 * Returns every file found (no DICOM filtering) so callers can explain rejections.
 */
export function readDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items || [])
  const plain = Array.from(dt.files || [])
  if (!items.length) return Promise.resolve(plain)

  const entries: FileSystemEntryLike[] = []
  const loose: File[] = []
  for (const item of items) {
    if (item.kind && item.kind !== 'file') continue
    const anyItem = item as DataTransferItem & {
      webkitGetAsEntry?: () => FileSystemEntryLike | null
    }
    const entry = anyItem.webkitGetAsEntry?.()
    if (entry) {
      entries.push(entry)
    } else {
      const file = item.getAsFile()
      if (file) loose.push(file)
    }
  }

  return (async () => {
    const collected: File[] = [...loose]
    for (const entry of entries) await walkEntry(entry, collected)
    return collected.length ? collected : plain
  })()
}

/** Recursively collect files from a drag-and-drop DataTransfer (supports folders). */
export async function collectFilesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  return filterDicomFiles(await readDroppedFiles(dt))
}

export function collectFilesFromFileList(list: FileList | null): File[] {
  if (!list?.length) return []
  return filterDicomFiles(Array.from(list))
}

export function displayPath(file: File): string {
  return file.webkitRelativePath || file.name
}

export function rejectReasonLabel(reason: FileRejectReason): string {
  switch (reason) {
    case 'empty':
      return 'Boş dosya'
    case 'oversized_file':
      return 'Dosya boyutu limiti aşıldı'
    case 'oversized_total':
      return 'Toplam yükleme limiti aşıldı'
    case 'too_many':
      return 'Dosya sayısı limiti aşıldı'
    case 'not_dicom':
      return 'DICOM değil / desteklenmiyor'
    case 'duplicate':
      return 'Yinelenen dosya'
    default:
      return 'Reddedildi'
  }
}
