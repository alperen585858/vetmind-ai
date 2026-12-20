import { describe, expect, it } from 'vitest'
import { PRESET_DEFS, presetsFor } from './viewerParts'

const ids = (f: Parameters<typeof presetsFor>[0]) => presetsFor(f).map((p) => p.id)

describe('presetsFor', () => {
  it('keeps the Hounsfield presets for CT', () => {
    expect(presetsFor({ modality: 'CT' })).toBe(PRESET_DEFS)
    expect(presetsFor({ modality: ' ct ' })).toBe(PRESET_DEFS)
  })

  it('offers no HU presets on a radiograph', () => {
    const list = ids({ modality: 'DX', pixelMin: 0, pixelMax: 4000 })
    expect(list).toEqual(['auto', 'lowContrast', 'fullRange', 'highContrast'])
    expect(list).not.toContain('bone')
  })

  it('adds the file window when the frame carries one', () => {
    const p = presetsFor({ modality: 'CR', defaultWindowCenter: 2000, defaultWindowWidth: 3000, pixelMin: 0, pixelMax: 4000 })
    expect(p.map((x) => x.id)).toEqual(['auto', 'file', 'lowContrast', 'fullRange', 'highContrast'])
    expect(p[1]).toMatchObject({ wc: 2000, ww: 3000 })
  })

  it('derives contrast steps from the pixel range', () => {
    const p = presetsFor({ modality: 'DX', pixelMin: 100, pixelMax: 1100 })
    expect(p.find((x) => x.id === 'fullRange')).toMatchObject({ wc: 600, ww: 1000 })
    expect(p.find((x) => x.id === 'lowContrast')).toMatchObject({ wc: 600, ww: 1500 })
    expect(p.find((x) => x.id === 'highContrast')).toMatchObject({ wc: 600, ww: 500 })
  })

  it('falls back to auto only for a flat or unknown frame', () => {
    expect(ids({ modality: 'MR', pixelMin: 5, pixelMax: 5 })).toEqual(['auto'])
    expect(ids(undefined)).toEqual(['auto'])
    expect(ids({})).toEqual(['auto'])
    expect(ids({ defaultWindowCenter: 1, defaultWindowWidth: 0 })).toEqual(['auto'])
  })
})
