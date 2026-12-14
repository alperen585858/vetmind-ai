import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { asFile, syntheticDicom } from '../../shared/lib/__fixtures__/syntheticDicom'
import { MAX_VIEWER_FRAMES } from '../../shared/lib/dicomFolder'
import type { DicomHeader } from '../../shared/lib/dicomHeaders'
import { VIEWER_PIXEL_BUDGET_BYTES, evict, useDicomViewerState, type DicomViewerState } from './useDicomViewerState'

const file = (series: string, i: number, patientName = 'YILMAZ^FINDIK') =>
  asFile(syntheticDicom({ rows: 2, cols: 2, samples: [0, 1, 2, i], seriesInstanceUid: series, sopInstanceUid: `${series}.${i}`, patientName }), `${series}-${i}.dcm`)

async function mount(files: File[]) {
  const ref: { current: DicomViewerState | null } = { current: null }
  function Probe({ files: f }: { files: File[] }) {
    ref.current = useDicomViewerState(f)
    return null
  }
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(Probe, { files })) })
  // React 19 holds updates until act() returns: flush a little on each try, wait outside act.
  const settle = () => vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    expect(ref.current!.framesLoading).toBe(false)
    expect(ref.current!.headersLoading).toBe(false)
  }, { timeout: 10000 })
  await settle()
  return { state: () => ref.current!, tree, settle }
}

const seriesOf = (s: DicomViewerState) => new Set(s.frames.map((f) => f.seriesInstanceUid))

describe('New Case viewer beyond the first 96 files', () => {
  it('decodes a budget but reads every header and lists undecoded files in their series', async () => {
    const files = [...Array.from({ length: 100 }, (_, i) => file('1.1', i)), ...Array.from({ length: 30 }, (_, i) => file('2.2', i, 'DEMIR^KARABAS'))]
    const v = await mount(files)
    expect(v.state().loadedCount).toBe(MAX_VIEWER_FRAMES)
    expect(v.state().frames).toHaveLength(MAX_VIEWER_FRAMES)
    expect(seriesOf(v.state())).toEqual(new Set(['1.1']))
    expect(v.state().headers).toHaveLength(130)
    // Undecoded files appear under their real series, not as "other files".
    expect(v.state().headerFrames).toHaveLength(34)
    expect(new Set(v.state().headerFrames.map((f) => f.seriesInstanceUid))).toEqual(new Set(['1.1', '2.2']))
    await act(async () => v.tree.unmount())
  })

  it('loads a series when the user picks one that is not decoded yet', async () => {
    const second = Array.from({ length: 20 }, (_, i) => file('2.2', i))
    const v = await mount([...Array.from({ length: 100 }, (_, i) => file('1.1', i)), ...second])
    await act(async () => v.state().selectInstance({ seriesKey: '2.2', file: second[5], sopInstanceUid: '2.2.5' }))
    await v.settle()
    expect(seriesOf(v.state())).toContain('2.2')
    expect(v.state().frames.filter((f) => f.seriesInstanceUid === '2.2')).toHaveLength(20)
    expect(v.state().focusSopUid).toBe('2.2.5')
    expect(v.state().headerFrames.some((f) => f.seriesInstanceUid === '2.2')).toBe(false)
    await act(async () => v.tree.unmount())
  })

  it('load more continues with the series being viewed', async () => {
    const v = await mount(Array.from({ length: 120 }, (_, i) => file('1.1', i)))
    await act(async () => v.state().onActiveFrameChange(v.state().frames[0]!))
    await act(async () => v.state().loadMore())
    await v.settle()
    expect(v.state().loadedCount).toBe(120)
    expect(v.state().frames).toHaveLength(120)
    expect(v.state().headerFrames).toHaveLength(0)
    await act(async () => v.tree.unmount())
  })
})

describe('viewer pixel budget', () => {
  const h = (rows: number): DicomHeader => ({ fileName: 'x', ok: true, rows, cols: rows, numberOfFrames: 1 })
  const fake = (n: number) => Array.from({ length: n }, (_, i) => new File([], `f${i}`))

  it('releases the least recently requested files of other series first', () => {
    const old = fake(MAX_VIEWER_FRAMES)
    const fresh = fake(MAX_VIEWER_FRAMES)
    const headers = new Map([...old, ...fresh].map((f) => [f, h(1024)])) // 4 MiB each, 768 MiB in all
    const out = evict([...old, ...fresh], new Set(fresh), headers)
    expect(out.length * 1024 * 1024 * 4).toBeLessThanOrEqual(VIEWER_PIXEL_BUDGET_BYTES)
    expect(fresh.every((f) => out.includes(f))).toBe(true)
    // Oldest requests go first; the most recent of the old ones survive.
    expect(out).not.toContain(old[0])
    expect(out).toContain(old[MAX_VIEWER_FRAMES - 1])
  })

  it('keeps the files just requested even when they alone exceed the budget', () => {
    const old = fake(10)
    const fresh = fake(MAX_VIEWER_FRAMES)
    const headers = new Map([...old, ...fresh].map((f) => [f, h(2048)]))
    expect(evict([...old, ...fresh], new Set(fresh), headers)).toEqual(fresh)
  })

  it('never drops below one viewer budget of files', () => {
    const files = fake(MAX_VIEWER_FRAMES)
    const headers = new Map(files.map((f) => [f, h(8192)]))
    expect(evict(files, new Set(), headers)).toHaveLength(MAX_VIEWER_FRAMES)
  })
})
