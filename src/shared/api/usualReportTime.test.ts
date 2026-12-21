import { afterEach, expect, it, vi } from 'vitest'
import type { Priority } from '../types'
import { getUsualReportTime } from './cases'

afterEach(() => vi.unstubAllGlobals())

// The case carries the urgency as the screen shows it; the server refused those words (422) and
// the "usually ready in about … hours" line never appeared.
it.each<[Priority, string]>([['Normal', 'normal'], ['Yüksek', 'high'], ['Acil', 'urgent'], ['STAT', 'stat']])(
  'asks for %s cases with the word the server knows',
  async (priority, code) => {
    const fetch = vi.fn(async () => new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    await getUsualReportTime(priority)
    const [url] = fetch.mock.calls[0] as unknown as [string]
    expect(url).toMatch(new RegExp(`/cases/usual-report-time\\?priority=${code}$`))
  },
)
