import { describe, expect, it } from 'vitest'
import { renderFrameToCanvas, type DicomFramePreview } from './dicomPreview'

const PIXELS = [-1024, -600, -100, -0.5, 0, 0.5, 1, 39.9, 40, 100.25, 255, 399.5, 1000, 3000, 4095, 12.3456]

// Recorded from the implementation before the render loop was optimised.
const EXPECTED = [[0, 0, 38, 102, 102, 102, 103, 127, 128, 166, 255, 255, 255, 255, 255, 110, 255], [0, 0, 0, 0, 0, 2, 3, 127, 128, 255, 255, 255, 255, 255, 255, 39, 255], [200, 128, 42, 26, 26, 25, 25, 19, 19, 8, 0, 0, 0, 0, 0, 23, 255], [0, 0, 0, 3, 3, 3, 3, 5, 5, 9, 19, 28, 65, 190, 255, 4, 255], [0, 0, 0, 0, 0, 0, 0, 0, 0, 191, 255, 255, 255, 255, 255, 0, 255], [255, 255, 255, 255, 255, 255, 255, 255, 255, 118, 0, 0, 0, 0, 0, 255, 255], [0, 0, 13, 89, 89, 90, 90, 120, 120, 166, 255, 255, 255, 255, 255, 99, 255]]

function render(opts: { wc: number; ww: number; invert?: boolean }, photometric = 'MONOCHROME2', canvasIn?: HTMLCanvasElement) {
  let data: Uint8ClampedArray | undefined
  const ctx = {
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img: { data: Uint8ClampedArray }) => {
      data = Uint8ClampedArray.from(img.data)
    },
  }
  const canvas = canvasIn ?? ({ width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement)
  const frame = { fileName: 'g.dcm', ok: true, rows: 4, cols: 4, pixels: new Float32Array(PIXELS), photometric } as DicomFramePreview
  renderFrameToCanvas(canvas, frame, { windowCenter: opts.wc, windowWidth: opts.ww, invert: opts.invert })
  return Array.from(data!).filter((_, i) => i % 4 === 0).concat(Array.from(data!).filter((_, i) => i % 4 === 3).slice(0, 1))
}

describe('renderFrameToCanvas golden bytes', () => {
  it('matches the recorded output (red channel x16, then alpha)', () => {
    const cases = [
      render({ wc: 40, ww: 400 }),
      render({ wc: 40, ww: 80 }),
      render({ wc: -600, ww: 1500, invert: true }),
      render({ wc: 2000, ww: 4096 }),
      render({ wc: 100, ww: 0 }),
      render({ wc: 100, ww: 7 }, 'MONOCHROME1'),
      render({ wc: 50, ww: 333.3, invert: true }, 'MONOCHROME1'),
    ]
    expect(cases).toEqual(EXPECTED)
  })

  it('gives the same bytes when one canvas is repainted again and again (reused image buffer)', () => {
    let created = 0
    let data: Uint8ClampedArray | undefined
    const ctx = {
      createImageData: (w: number, h: number) => {
        created += 1
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
      },
      putImageData: (img: { data: Uint8ClampedArray }) => {
        data = Uint8ClampedArray.from(img.data)
      },
    }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
    const paint = (wc: number, ww: number, invert: boolean | undefined, photometric: string) => {
      const frame = { fileName: 'g.dcm', ok: true, rows: 4, cols: 4, pixels: new Float32Array(PIXELS), photometric } as DicomFramePreview
      renderFrameToCanvas(canvas, frame, { windowCenter: wc, windowWidth: ww, invert })
      return Array.from(data!).filter((_, i) => i % 4 === 0).concat(Array.from(data!).filter((_, i) => i % 4 === 3).slice(0, 1))
    }
    const cases = [
      paint(40, 400, undefined, 'MONOCHROME2'),
      paint(40, 80, undefined, 'MONOCHROME2'),
      paint(-600, 1500, true, 'MONOCHROME2'),
      paint(2000, 4096, undefined, 'MONOCHROME2'),
      paint(100, 0, undefined, 'MONOCHROME2'),
      paint(100, 7, undefined, 'MONOCHROME1'),
      paint(50, 333.3, true, 'MONOCHROME1'),
    ]
    expect(cases).toEqual(EXPECTED)
    expect(created).toBe(1)
  })
})

describe('buildDicomPreviews onFrames', () => {
  it('reports growing partial sets, never after abort, and returns the full set', async () => {
    const { asFile, syntheticDicom } = await import('./__fixtures__/syntheticDicom')
    const { buildDicomPreviews } = await import('./dicomPreview')
    const files = [1, 2, 3].map((n) =>
      asFile(syntheticDicom({ rows: 1, cols: 1, samples: [n], sopInstanceUid: `1.2.3.${n}` }), `f${n}.dcm`),
    )
    const sizes: number[] = []
    const all = await buildDicomPreviews(files, { onFrames: (f) => sizes.push(f.length) })
    expect(sizes).toEqual([1, 2])
    expect(all).toHaveLength(3)

    const ac = new AbortController()
    const seen: number[] = []
    await buildDicomPreviews(files, {
      signal: ac.signal,
      onFrames: (f) => {
        seen.push(f.length)
        ac.abort()
      },
    })
    expect(seen).toEqual([1])
  })
})
