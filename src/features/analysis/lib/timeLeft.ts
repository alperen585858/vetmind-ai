import type { AnalysisTimeLeft } from '../../../shared/api/analysis'

const KEY = 'cases.processing.'

/** The line under the progress bar: the place in line, or the server's range, counted down by the seconds since it arrived. */
export function timeLeftText(
  estimate: AnalysisTimeLeft,
  secondsSince: number,
): { key: string; params?: Record<string, string> } {
  if (estimate.state === 'queued') {
    const ahead = estimate.ahead ?? 0
    return ahead > 0 ? { key: `${KEY}queueAhead`, params: { n: String(ahead) } } : { key: `${KEY}queueNext` }
  }
  if (estimate.state === 'finishing') return { key: `${KEY}timeLeftFinishing` }
  if (estimate.state === 'longer_than_usual') return { key: `${KEY}timeLeftLonger` }
  if (estimate.state !== 'estimated' || estimate.high_s == null) return { key: `${KEY}timeLeftUnknown` }
  const since = Math.max(0, secondsSince)
  const highS = estimate.high_s - since
  if (highS <= 0) return { key: `${KEY}timeLeftLonger` }
  const high = Math.ceil(highS / 60)
  const low = Math.floor(Math.max(0, (estimate.low_s ?? 0) - since) / 60)
  if (low === 0) return { key: `${KEY}timeLeftUnder`, params: { high: String(high) } }
  if (low === high) return { key: `${KEY}timeLeftAbout`, params: { high: String(high) } }
  return { key: `${KEY}timeLeftRange`, params: { low: String(low), high: String(high) } }
}
