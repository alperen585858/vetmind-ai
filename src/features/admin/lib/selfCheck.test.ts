import { describe, expect, it } from 'vitest'
import { selfCheckText } from './selfCheck'

const t = (key: string, p?: Record<string, unknown>) => `${key}${p ? JSON.stringify(p) : ''}`

describe('selfCheckText', () => {
  it('shows how many findings with fields went against their own text', () => {
    const out = selfCheckText({ cases: 4, with_fields: 9, against_text: 2, cases_against: 2 }, t as never)
    expect(out.short).toBe('modelReview.selfCheckShort{"n":2,"of":9}')
    expect(out.full).toContain('"cases":4')
    expect(out.full).toContain('"casesAgainst":2')
  })

  it('shows a dash for a model without fields and for an older backend', () => {
    expect(selfCheckText({ cases: 0, with_fields: 0, against_text: 0, cases_against: 0 }, t as never).short).toBe('—')
    expect(selfCheckText(undefined, t as never).full).toBe('modelReview.selfCheckNone')
  })
})
