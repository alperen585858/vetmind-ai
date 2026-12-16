import { describe, expect, it } from 'vitest'
import { calendarFile } from './calendarFile'

const now = new Date('2026-12-16T10:20:30.456Z')

describe('calendarFile', () => {
  it('is a whole-day entry that ends the next day, also at the end of a year', () => {
    const lines = calendarFile({ uid: 'u', date: '2026-12-31', title: 'Kontrol' }, now).split('\r\n')
    expect(lines).toContain('DTSTART;VALUE=DATE:20261231')
    expect(lines).toContain('DTEND;VALUE=DATE:20270101')
    expect(lines).toContain('DTSTAMP:20261216T102030Z')
    expect(lines[lines.length - 1]).toBe('')
  })

  it('escapes typed text, so it cannot add calendar lines of its own', () => {
    const out = calendarFile({ uid: 'u', date: '2026-12-31', title: 'a,b;c\\d', description: 'x\r\nEND:VEVENT\ry' }, now)
    expect(out).toContain('SUMMARY:a\\,b\\;c\\\\d\r\n')
    expect(out).toContain('DESCRIPTION:x\\nEND:VEVENT\\ny\r\n')
    expect(out.split(/\r\n|\r|\n/).filter((l) => l === 'END:VEVENT')).toHaveLength(1)
  })

  it('folds long lines by bytes without losing Turkish letters', () => {
    const title = 'ğüşıöç '.repeat(30).trim()
    const out = calendarFile({ uid: 'u', date: '2026-12-31', title }, now)
    for (const l of out.split('\r\n')) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75)
    expect(out.replace(/\r\n /g, '')).toContain(`SUMMARY:${title}`)
  })
})
