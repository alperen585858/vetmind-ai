import { describe, expect, it } from 'vitest'
import { formatHours } from './formatHours'

const t = (key: string, p?: Record<string, string | number>) => `${key}:${JSON.stringify(p ?? {})}`

describe('formatHours', () => {
  it('uses minutes, hours and days', () => {
    expect(formatHours(0.5, t)).toBe('time.minutes:{"m":30}')
    expect(formatHours(5.25, t)).toBe('time.hoursMinutes:{"h":5,"m":15}')
    expect(formatHours(3, t)).toBe('time.hours:{"h":3}')
    expect(formatHours(50, t)).toBe('time.daysHours:{"d":2,"h":2}')
    expect(formatHours(48, t)).toBe('time.days:{"d":2}')
  })
})
