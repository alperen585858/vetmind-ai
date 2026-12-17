import type { TeamWorkload } from '../../../shared/api/cases'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import type { BackendManagedUser, VetCase } from '../../../shared/types'

export type TeamCounts = { total: number; open: number; overdue: number; dueSoon: number; approved: number }

export type RadiologistRow = TeamCounts & { id: string; name: string; openCases: VetCase[] }

export type VetRow = TeamCounts & {
  email: string
  name: string
  active: boolean | null
  recent: VetCase[]
}

function emptyCounts(): TeamCounts {
  return { total: 0, open: 0, overdue: 0, dueSoon: 0, approved: 0 }
}

function countsOf(c: { total: number; open: number; overdue: number; due_soon: number; approved: number }): TeamCounts {
  return { total: c.total, open: c.open, overdue: c.overdue, dueSoon: c.due_soon, approved: c.approved }
}

/**
 * Radiologists with cases at this clinic (and the clinic's active radiologist staff), plus the
 * open cases nobody has been assigned. Counts come from the server over every visible case
 * (#368); ``openCases`` / ``unassigned`` are only the first few, least time left first.
 */
export function radiologistRows(team: TeamWorkload | null, locale: string, staff: BackendManagedUser[] = []) {
  const byId = new Map<string, RadiologistRow>()
  for (const s of staff) {
    if (s.role !== 'expert' || !s.active) continue
    const id = s.email.toLowerCase()
    byId.set(id, { id, name: s.display_name || s.email, openCases: [], ...emptyCounts() })
  }
  for (const r of team?.reviewers ?? []) {
    const known = byId.get(r.id)
    byId.set(r.id, {
      id: r.id,
      name: known?.name ?? (r.name || r.id),
      openCases: r.open_cases.map(summaryToVetCase),
      ...countsOf(r),
    })
  }
  const rows = [...byId.values()]
  rows.sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name, locale))
  return {
    rows,
    unassigned: (team?.unassigned_cases ?? []).map(summaryToVetCase),
    unassignedCount: team?.unassigned_open ?? 0,
    overdue: team?.overdue ?? 0,
  }
}

/** The clinic's vets (staff list) with the cases each one sent; senders not in the staff list are added too. */
export function vetRows(team: TeamWorkload | null, staff: BackendManagedUser[], locale: string): VetRow[] {
  const byEmail = new Map<string, VetRow>()
  for (const s of staff) {
    if (s.role !== 'vet') continue
    const email = s.email.toLowerCase()
    byEmail.set(email, { email, name: s.display_name || s.email, active: s.active, recent: [], ...emptyCounts() })
  }
  for (const v of team?.senders ?? []) {
    const known = byEmail.get(v.email)
    // Without a staff list (backend offline) show every sender; otherwise only the clinic's vets.
    if (!known && staff.length) continue
    byEmail.set(v.email, {
      email: v.email,
      name: known?.name ?? v.email,
      active: known?.active ?? null,
      recent: v.recent.map(summaryToVetCase),
      ...countsOf(v),
    })
  }
  // A removed (inactive) vet stays listed only while they have cases at the clinic.
  const rows = [...byEmail.values()].filter((r) => r.active !== false || r.total > 0)
  rows.sort((a, b) => b.open - a.open || b.total - a.total || a.name.localeCompare(b.name, locale))
  return rows
}
