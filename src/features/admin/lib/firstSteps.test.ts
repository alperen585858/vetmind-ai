import { expect, it } from 'vitest'
import type { BackendClinicStats } from '../../../shared/types'
import { firstSteps } from './firstSteps'

const staff = (...people: [role: string, active: boolean][]) =>
  people.map(([role, active]) => ({ role, active })) as BackendClinicStats['staff']
const done = (stats: Parameters<typeof firstSteps>[0]) => firstSteps(stats).filter((s) => s.done).map((s) => s.key)

it('ticks only what the clinic really has', () => {
  expect(done({ case_count: 0, staff: staff(['clinic_owner', true]) })).toEqual([])
  expect(done({ case_count: 0, staff: staff(['vet', true], ['expert', false]) })).toEqual(['vet'])
  expect(done({ case_count: 2, staff: staff(['vet', true], ['expert', true]) })).toEqual(['vet', 'radiologist', 'firstCase'])
  expect(done({ case_count: 0, staff: [], clinic_name: 'Örnek Klinik' })).toEqual(['clinicName'])
})
