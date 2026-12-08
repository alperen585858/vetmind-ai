import { expect, it } from 'vitest'
import { recentMonths } from './MonthlyReportCard'

it('lists the last months newest first, across the year boundary', () => {
  expect(recentMonths(new Date('2027-02-10T12:00:00Z'), 4)).toEqual(['2027-02', '2027-01', '2026-12', '2026-11'])
  expect(recentMonths(new Date('2026-12-08T00:00:00Z'))).toHaveLength(12)
})
