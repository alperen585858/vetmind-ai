import { describe, expect, it } from 'vitest'
import { createTranslator } from '../../../i18n'
import { conflictCallsText } from './conflictCalls'

const t = createTranslator('tr')

describe('conflictCallsText', () => {
  it('a dash when no conflict was decided, also for an older backend', () => {
    expect(conflictCallsText(undefined, t).short).toBe('—')
    expect(conflictCallsText({ held: 0, not_held: 0, neither: 0, cannot_tell: 0 }, t).short).toBe('—')
  })
  it('right and not right in the cell, every kind in the full text', () => {
    const out = conflictCallsText({ held: 2, not_held: 1, neither: 3, cannot_tell: 4 }, t)
    expect(out.short).toContain('2')
    expect(out.short).toContain('1')
    for (const n of ['2', '1', '3', '4']) expect(out.full).toContain(n)
  })
})
