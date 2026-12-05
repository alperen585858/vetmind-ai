import { expect, it } from 'vitest'
import { buildSeriesItems } from './SeriesExplorer'
import { buildDicomFramePreviews } from '../../shared/lib/dicomPreview'
import { syntheticDicom } from '../../shared/lib/__fixtures__/syntheticDicom'
import type { DicomStudyMeta } from '../../shared/types'

async function sources() {
  const make = (path: string, sample: number) => {
    const file = new File([syntheticDicom({ rows: 1, cols: 1, samples: [sample] })], 'IM000001.dcm')
    Object.defineProperty(file, 'webkitRelativePath', { value: path })
    return file
  }
  const a = make('T1/IM000001.dcm', 1), b = make('T2/IM000001.dcm', 2)
  const af = await buildDicomFramePreviews(a), bf = await buildDicomFramePreviews(b)
  // Synthetic files deliberately share a filename; assign distinct series/SOP metadata.
  af[0]!.seriesInstanceUid = 'A'; af[0]!.sopInstanceUid = 'A1'
  bf[0]!.seriesInstanceUid = 'B'; bf[0]!.sopInstanceUid = 'B1'
  return { a, b, frames: [...af, ...bf] }
}

it('associates each decoded same-name row with its own source file', async () => {
  const { a, b, frames } = await sources()
  const tree = buildSeriesItems([a, b], frames, null)
  expect(tree.series).toHaveLength(2)
  expect(tree.series[0]!.instances[0]!.file).toBe(a)
  expect(tree.series[1]!.instances[0]!.file).toBe(b)
})

it('preserves the same association after backend metadata arrives', async () => {
  const { a, b, frames } = await sources()
  const study = { series: [
    { series_instance_uid: 'A', instances: [{ filename: a.name, sop_instance_uid: 'A1' }] },
    { series_instance_uid: 'B', instances: [{ filename: b.name, sop_instance_uid: 'B1' }] },
  ] } as DicomStudyMeta
  const tree = buildSeriesItems([a, b], frames, study)
  expect(tree.series[0]!.instances[0]!.file).toBe(a)
  expect(tree.series[1]!.instances[0]!.file).toBe(b)
})

it('never assigns an ambiguous backend filename to the last file', async () => {
  const { a, b } = await sources()
  const study = { series: [{ series_instance_uid: 'A', instances: [{ filename: a.name, sop_instance_uid: 'A1' }] }] } as DicomStudyMeta
  expect(buildSeriesItems([a, b], [], study).series[0]!.instances[0]!.file).toBeUndefined()
})

it('gives multiframe rows distinct React keys', async () => {
  const { a, frames } = await sources()
  const one = { ...frames[0]!, frameIndex: 0, relativePath: 'T1/IM000001.dcm' }
  const two = { ...one, frameIndex: 1 }
  const rows = buildSeriesItems([a], [one, two], null).series[0]!.instances
  expect(new Set(rows.map((r) => r.id)).size).toBe(2)
  expect(rows.every((r) => r.file === a)).toBe(true)
})

it('keeps ambiguous files available for explicit removal by their full paths', async () => {
  const { a, b } = await sources()
  const study = { series: [{ series_instance_uid: 'A', instances: [{ filename: a.name }] }] } as DicomStudyMeta
  const tree = buildSeriesItems([a, b], [], study)
  expect(tree.unresolvedFiles).toEqual([a, b])
})
