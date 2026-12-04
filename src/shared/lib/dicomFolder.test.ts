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
