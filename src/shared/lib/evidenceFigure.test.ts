import { describe, expect, it } from 'vitest'
import { canBeReportFigure } from './evidenceFigure'

const box = { x_min: 1, y_min: 1, x_max: 5, y_max: 5 }

describe('canBeReportFigure', () => {
  it('refuses a mark with no place on the image (demo model hint)', () => {
    expect(canBeReportFigure({ overlay_ref: null, bbox: null, sop_instance_uid: null })).toBe(false)
    expect(canBeReportFigure({})).toBe(false)
  })

  it('refuses a box without its slice', () => {
    expect(canBeReportFigure({ bbox: box, sop_instance_uid: null })).toBe(false)
  })

  it('accepts a drawn overlay or a box on a known slice', () => {
    expect(canBeReportFigure({ overlay_ref: 'overlays/a.png' })).toBe(true)
    expect(canBeReportFigure({ bbox: box, sop_instance_uid: '1.2.3' })).toBe(true)
  })
})
