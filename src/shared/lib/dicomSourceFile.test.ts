import { expect, it } from 'vitest'
import { asFile, syntheticDicom } from './__fixtures__/syntheticDicom'
import { buildDicomFramePreviews } from './dicomPreview'
import { dicomSourceFileOf } from './dicomSourceFile'

it('retains the exact source of same-name files without serialising it', async () => {
  const a = asFile(syntheticDicom({ rows: 1, cols: 1, samples: [1] }))
  const b = asFile(syntheticDicom({ rows: 1, cols: 1, samples: [2] }))
  expect(a.name).toBe(b.name)
  const [af] = await buildDicomFramePreviews(a)
  const [bf] = await buildDicomFramePreviews(b)
  expect(dicomSourceFileOf(af!)).toBe(a)
  expect(dicomSourceFileOf(bf!)).toBe(b)
  expect(Object.values(af!)).not.toContain(a)
  expect(dicomSourceFileOf(JSON.parse(JSON.stringify(af)))).toBeUndefined()
})

it('retains source identity when parsing fails', async () => {
  const file = new File(['not a DICOM'], 'broken.dcm')
  const [frame] = await buildDicomFramePreviews(file)
  expect(frame!.ok).toBe(false)
  expect(dicomSourceFileOf(frame!)).toBe(file)
})
