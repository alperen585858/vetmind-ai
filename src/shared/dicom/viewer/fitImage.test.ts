import { describe, expect, it } from 'vitest'
import { clientToNativePixel } from '../viewerCoords'
import { fitImage } from './fitImage'

describe('fitImage', () => {
  it('enlarges a small image and shrinks a large one to the same area', () => {
    expect(fitImage({ cols: 128, rows: 128 }, { width: 850, height: 760 })).toEqual({ width: 760, height: 760 })
    expect(fitImage({ cols: 3000, rows: 2000 }, { width: 600, height: 700 })).toEqual({ width: 600, height: 400 })
  })

  it('keeps a quarter-turned image inside the area', () => {
    expect(fitImage({ cols: 200, rows: 100 }, { width: 800, height: 600 }, 90)).toEqual({ width: 600, height: 300 })
  })

  it('has no size before the area is measured', () => {
    expect(fitImage({ cols: 128, rows: 128 }, { width: 0, height: 0 })).toBeNull()
  })

  it.each([0, 90, 180, 270])('the same anatomical point is the same pixel at every size (rotation %i)', (rotationDeg) => {
    const image = { cols: 256, rows: 192 }
    const at = (area: { width: number; height: number }) => {
      const size = fitImage(image, area, rotationDeg)!
      // A point a quarter of the way right of the image centre, before rotation.
      const r = (rotationDeg * Math.PI) / 180
      const d = size.width / 4
      return clientToNativePixel(500 + d * Math.cos(r), 400 + d * Math.sin(r), {
        originClientX: 500, originClientY: 400, contentWidth: size.width, contentHeight: size.height,
        ...image, panX: 0, panY: 0, zoom: 1, rotationDeg, flipH: false, flipV: false,
      })
    }
    for (const area of [{ width: 300, height: 260 }, { width: 900, height: 760 }]) {
      expect(at(area).x).toBeCloseTo(192, 5)
      expect(at(area).y).toBeCloseTo(96, 5)
    }
  })
})
