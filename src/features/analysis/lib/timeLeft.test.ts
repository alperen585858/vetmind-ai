import { describe, expect, it } from 'vitest'
import { timeLeftText } from './timeLeft'

const estimated = (low_s: number, high_s: number) => ({ state: 'estimated' as const, low_s, high_s })
const key = (name: string) => `cases.processing.${name}`

describe('timeLeftText', () => {
  it('shows the place in line while the analysis waits', () => {
    const queued = (ahead: number) => timeLeftText({ state: 'queued', low_s: null, high_s: null, ahead }, 0)
    expect(queued(3)).toEqual({ key: key('queueAhead'), params: { n: '3' } })
    expect(queued(0)).toEqual({ key: key('queueNext') })
  })

  it('shows a range in minutes and counts it down', () => {
    expect(timeLeftText(estimated(130, 290), 0)).toEqual({ key: key('timeLeftRange'), params: { low: '2', high: '5' } })
    expect(timeLeftText(estimated(130, 290), 60)).toEqual({ key: key('timeLeftRange'), params: { low: '1', high: '4' } })
    expect(timeLeftText(estimated(130, 290), 120)).toEqual({ key: key('timeLeftUnder'), params: { high: '3' } })
  })

  it('shows one number when both ends are the same minute', () => {
    expect(timeLeftText(estimated(120, 120), 0)).toEqual({ key: key('timeLeftAbout'), params: { high: '2' } })
  })

  it('says it takes longer once the range has passed, never zero or less', () => {
    expect(timeLeftText(estimated(0, 40), 39)).toEqual({ key: key('timeLeftUnder'), params: { high: '1' } })
    expect(timeLeftText(estimated(0, 40), 40).key).toBe(key('timeLeftLonger'))
  })

  it('gives no number without a measurement', () => {
    expect(timeLeftText({ state: 'unknown', low_s: null, high_s: null }, 0)).toEqual({ key: key('timeLeftUnknown') })
    expect(timeLeftText({ state: 'finishing', low_s: null, high_s: null }, 500).key).toBe(key('timeLeftFinishing'))
  })
})
