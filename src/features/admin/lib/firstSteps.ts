import type { BackendClinicStats } from '../../../shared/types'

/** Read from what the clinic has, so nothing is stored and a step cannot be ticked by hand. */
export function firstSteps(stats: Pick<BackendClinicStats, 'case_count' | 'staff'>) {
  const has = (role: string) => stats.staff.some((u) => u.active && u.role === role)
  return [
    { key: 'vet', to: '/ekibim', done: has('vet') },
    { key: 'radiologist', to: '/ekibim', done: has('expert') },
    // Only a vet may open a case, so there is no page to send the owner to.
    { key: 'firstCase', to: null, done: stats.case_count > 0 },
  ] as const
}
