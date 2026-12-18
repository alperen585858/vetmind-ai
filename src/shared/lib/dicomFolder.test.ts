import { describe, expect, it } from 'vitest'
import {
  MAX_DICOM_FILE_BYTES,
  MAX_DICOM_FILES,
  fileIdentityKey,
  filterDicomFiles,
  isLikelyDicomFile,
  sniffDicomPart10,
  validateDicomSelectionSync,
  validateDicomSelectionAsync,
  collectFilesFromFileList,
  collectFilesFromDataTransfer,
  readDroppedFiles,
} from './dicomFolder'

function makeFile(name: string, size: number, opts?: { lastModified?: number; type?: string }): File {
  const buf = new Uint8Array(Math.min(size, 256))
  const file = new File([buf], name, {
    type: opts?.type ?? 'application/dicom',
    lastModified: opts?.lastModified ?? 1,
  })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

function makePart10File(name: string, extra = 0): File {
  const bytes = new Uint8Array(132 + extra)
  bytes[128] = 0x44
  bytes[129] = 0x49
  bytes[130] = 0x43
  bytes[131] = 0x4d
  return new File([bytes], name, { type: 'application/dicom', lastModified: 1 })
}

describe('dicomFolder heuristics', () => {
  it('accepts .dcm and extensionless dumps', () => {
    expect(isLikelyDicomFile(makeFile('a.dcm', 200))).toBe(true)
    expect(isLikelyDicomFile(makeFile('12345', 200))).toBe(true)
    expect(isLikelyDicomFile(makeFile('notes.txt', 200, { type: 'text/plain' }))).toBe(false)
    expect(isLikelyDicomFile(makeFile('empty.dcm', 0))).toBe(false)
  })

  it('dedupes by identity key', () => {
    const a = makeFile('a.dcm', 100, { lastModified: 9 })
    const b = makeFile('a.dcm', 100, { lastModified: 9 })
    const c = makeFile('a.dcm', 100, { lastModified: 10 })
    expect(fileIdentityKey(a)).toBe(fileIdentityKey(b))
    const filtered = filterDicomFiles([a, b, c])
    expect(filtered).toHaveLength(2)
  })

  it('rejects oversized files and duplicates in sync validation', () => {
    const existing = [makeFile('keep.dcm', 100)]
    const oversized = makeFile('big.dcm', MAX_DICOM_FILE_BYTES + 1)
    const dup = makeFile('keep.dcm', 100)
    const ok = makeFile('ok.dcm', 50)
    const result = validateDicomSelectionSync([oversized, dup, ok], existing)
    expect(result.accepted.map((f) => f.name).sort()).toEqual(['keep.dcm', 'ok.dcm'])
    expect(result.rejected.some((r) => r.reason === 'oversized_file')).toBe(true)
    expect(result.rejected.some((r) => r.reason === 'duplicate')).toBe(true)
  })

  it('caps file count', () => {
    const existing = Array.from({ length: MAX_DICOM_FILES }, (_, i) => makeFile(`f${i}.dcm`, 10))
    const extra = makeFile('extra.dcm', 10)
    const result = validateDicomSelectionSync([extra], existing)
    expect(result.accepted).toHaveLength(MAX_DICOM_FILES)
    expect(result.rejected.some((r) => r.reason === 'too_many')).toBe(true)
  })

  it('sniffs Part-10 DICM magic', async () => {
    const good = makePart10File('good.dcm')
    const bad = makeFile('bad.dcm', 200)
    expect(await sniffDicomPart10(good)).toBe(true)
    expect(await sniffDicomPart10(bad)).toBe(false)
  })
})


describe('PACS filename selection (#202)', () => {
  it.each(['scan.dcm', 'scan.IMA', 'scan.ima', '1.2.840.10008.12345', '12345'])(
    'accepts identical Part-10 content named %s through both collectors and validation', async (name) => {
      const file = makePart10File(name)
      const list = [file] as unknown as FileList
      expect(collectFilesFromFileList(list)).toEqual([file])
      expect(await collectFilesFromDataTransfer({ files: list, items: [] } as unknown as DataTransfer)).toEqual([file])
      const result = await validateDicomSelectionAsync([file])
      expect(result.accepted).toEqual([file])
      expect(result.rejected).toEqual([])
    },
  )

  it.each(['fake.IMA', '1.2.840.123', 'fake.dcm'])(
    'rejects arbitrary content named %s with an explicit reason', async (name) => {
      const result = await validateDicomSelectionAsync([makeFile(name, 200)])
      expect(result.accepted).toEqual([])
      expect(result.rejected).toEqual([expect.objectContaining({ name, reason: 'not_dicom' })])
    },
  )

  it('retains existing files and rejects unreadable candidates', async () => {
    const existing = makePart10File('keep.dcm')
    const unreadable = makePart10File('broken.IMA')
    Object.defineProperty(unreadable, 'slice', { value: () => { throw new Error('read failed') } })
    const result = await validateDicomSelectionAsync([unreadable], [existing])
    expect(result.accepted).toEqual([existing])
    expect(result.rejected[0].reason).toBe('not_dicom')
  })
})

it('enforces remaining aggregate budget when another selection already occupies it', () => {
  const budget = 512 * 1024 * 1024
  const existing = Array.from({ length: 8 }, (_, i) => makeFile(`large-${i}.dcm`, budget / 8))
  const result = validateDicomSelectionSync([makeFile('extra.IMA', 132)], existing)
  expect(result.accepted).toEqual(existing)
  expect(result.rejected).toContainEqual(expect.objectContaining({ name: 'extra.IMA', reason: 'oversized_total' }))
})

it('accepts the exact per-file limit and rejects one byte above', () => {
  const equal = makeFile('equal.IMA', MAX_DICOM_FILE_BYTES)
  const above = makeFile('above.IMA', MAX_DICOM_FILE_BYTES + 1)
  const result = validateDicomSelectionSync([equal, above])
  expect(result.accepted).toEqual([equal])
  expect(result.rejected).toContainEqual(expect.objectContaining({ name: 'above.IMA', reason: 'oversized_file' }))
})

type FakeEntry = {
  isFile: boolean
  isDirectory: boolean
  name: string
  fullPath: string
  file?: (ok: (f: File) => void) => void
  createReader?: () => { readEntries: (ok: (e: FakeEntry[]) => void) => void }
}

function fileEntry(path: string, file: File): FakeEntry {
  return { isFile: true, isDirectory: false, name: file.name, fullPath: path, file: (ok) => ok(file) }
}

function dirEntry(path: string, children: FakeEntry[]): FakeEntry {
  return {
    isFile: false,
    isDirectory: true,
    name: path.split('/').pop() ?? '',
    fullPath: path,
    // Browsers return directory children in batches until an empty batch.
    createReader: () => {
      const batches = [children.slice(0, 1), children.slice(1), []]
      return { readEntries: (ok) => ok(batches.shift() ?? []) }
    },
  }
}

function dropOf(entries: FakeEntry[]): DataTransfer {
  return {
    files: [] as unknown as FileList,
    items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => null })),
  } as unknown as DataTransfer
}

describe('dropped folders (New Case drag-and-drop)', () => {
  it('reads nested folders and keeps their paths', async () => {
    const t1 = makePart10File('IM000001.dcm')
    const t2 = makePart10File('IM000001.dcm')
    const notes = new File(['x'], 'notes.txt', { type: 'text/plain' })
    const drop = dropOf([
      dirEntry('/Study', [dirEntry('/Study/T1', [fileEntry('/Study/T1/IM000001.dcm', t1)]), dirEntry('/Study/T2', [fileEntry('/Study/T2/IM000001.dcm', t2), fileEntry('/Study/T2/notes.txt', notes)])]),
    ])
    const files = await readDroppedFiles(drop)
    expect(files.map((f) => f.webkitRelativePath)).toEqual(['Study/T1/IM000001.dcm', 'Study/T2/IM000001.dcm', 'Study/T2/notes.txt'])
    // Unfiltered: the caller explains why notes.txt is rejected.
    expect(files).toContain(notes)
  })

  it('does not treat same-named files in different series folders as duplicates', async () => {
    const drop = dropOf([
      dirEntry('/Study', [fileEntry('/Study/T1/IM1.dcm', makePart10File('IM1.dcm')), fileEntry('/Study/T2/IM1.dcm', makePart10File('IM1.dcm'))]),
    ])
    const result = validateDicomSelectionSync(await readDroppedFiles(drop))
    expect(result.accepted).toHaveLength(2)
    expect(result.rejected.filter((r) => r.reason === 'duplicate')).toHaveLength(0)
  })

  it('leaves a loose top-level file without a folder path', async () => {
    const file = makePart10File('single.dcm')
    const files = await readDroppedFiles(dropOf([fileEntry('/single.dcm', file)]))
    expect(files).toEqual([file])
    expect(file.webkitRelativePath || '').toBe('')
  })

  it('falls back to the plain file list when entries are unavailable', async () => {
    const file = makePart10File('a.dcm')
    const dt = { files: [file] as unknown as FileList, items: [] } as unknown as DataTransfer
    expect(await readDroppedFiles(dt)).toEqual([file])
  })

  it('collectFilesFromDataTransfer still filters to DICOM candidates', async () => {
    const dcm = makePart10File('a.dcm')
    const txt = new File(['x'], 'readme.txt', { type: 'text/plain' })
    const drop = dropOf([dirEntry('/S', [fileEntry('/S/a.dcm', dcm), fileEntry('/S/readme.txt', txt)])])
    expect(await collectFilesFromDataTransfer(drop)).toEqual([dcm])
  })
})

describe('mixed DICOM selections', () => {
  it('reserves the final slot for a file that passes the signature check', async () => {
    const existing = Array.from({ length: MAX_DICOM_FILES - 1 }, (_, i) => makePart10File(`old-${i}.dcm`))
    const valid = makePart10File('b.dcm')
    const result = await validateDicomSelectionAsync([makeFile('a.dcm', 200), valid], existing)
    expect(result.accepted[existing.length]).toBe(valid)
    expect(result.truncated).toBe(0)
    expect(result.rejected.map(r => r.reason)).toEqual(['not_dicom'])
  })

  it('does not charge unreadable bytes against the remaining byte limit', async () => {
    const existing = Array.from({ length: 8 }, (_, i) => makeFile(`original-${i}.dcm`, MAX_DICOM_FILE_BYTES - 25))
    const good = makePart10File('b.dcm', 68)
    const result = await validateDicomSelectionAsync([makeFile('a.dcm', 200), good], existing)
    expect(result.accepted[existing.length]).toBe(good)
    expect(result.totalBytes).toBe(MAX_DICOM_FILE_BYTES * 8)
  })

  it('honors cancellation during the final read', async () => {
    const controller = new AbortController()
    const pending = validateDicomSelectionAsync([makePart10File('last.dcm')], [], { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})

it('reports repeated files as duplicates, including repeated references', async () => {
  const file = makePart10File('scan.dcm')
  const result = await validateDicomSelectionAsync([file, file, makePart10File('scan.dcm')])
  expect(result.accepted).toHaveLength(1)
  expect(result.rejected.map(r => r.reason)).toEqual(['duplicate', 'duplicate'])
})

it('allows a valid copy when an unreadable file has the same identity', async () => {
  const good = makePart10File('same.dcm')
  const bad = makeFile(good.name, good.size)
  const result = await validateDicomSelectionAsync([bad, good])
  expect(result.accepted[0]).toBe(good)
  expect(result.rejected.map(r => r.reason)).toEqual(['not_dicom'])
})
