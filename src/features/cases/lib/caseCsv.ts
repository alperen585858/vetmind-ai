import type { TranslateFn } from '../../../i18n'
import { speciesLabel } from '../../../shared/lib/patientLabels'
import { studyLabel } from '../../../shared/lib/displayClean'
import { fmtDateTimeLocal } from '../../../shared/lib/format'
import { reviewerDisplay } from '../../../shared/lib/reviewer'
import { STATUS_META } from '../../../shared/ui/StatusBadge'
import type { VetCase } from '../../../shared/types'

/**
 * Case list as CSV for the clinic's own records (Excel-friendly: BOM + ';' separator,
 * which Turkish Excel expects). Cells that a spreadsheet would run as a formula
 * (=, +, -, @, tab, CR) are prefixed with ' so an imported patient name cannot execute.
 */

const FORMULA_START = /^[=+\-@\t\r]/

export function csvCell(value: unknown): string {
  let s = value == null ? '' : String(value)
  if (FORMULA_START.test(s)) s = `'${s}`
  if (/[";\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
  return s
}

/** List summaries carry no approval time; the report's release time stands in for it. */
function approvedAt(c: VetCase): string | undefined {
  if (c.approvedAt) return c.approvedAt
  return c.status === 'onaylandi' ? c.reportAvailableAt : undefined
}

export function casesToCsv(cases: VetCase[], t: TranslateFn, locale: 'tr' | 'en'): string {
  const header = [
    t('cases.csv.caseNo'),
    t('cases.patient'),
    t('cases.csv.species'),
    t('cases.csv.breed'),
    t('cases.csv.owner'),
    t('cases.csv.modality'),
    t('review.colRegion'),
    t('common.status'),
    t('cases.csv.priority'),
    t('cases.csv.submittedAt'),
    t('cases.csv.submittedBy'),
    t('cases.expert'),
    t('cases.csv.approvedAt'),
  ]
  const rows = cases.map((c) => [
    c.no,
    c.patient.name,
    speciesLabel(c.patient.species, t),
    c.patient.breed && !['—', '-'].includes(c.patient.breed.trim()) ? c.patient.breed : '',
    c.patient.ownerName && c.patient.ownerName !== '—' ? c.patient.ownerName : '',
    c.modality ?? '',
    c.anatomicalRegion ? studyLabel(t, null, c.anatomicalRegion) : '',
    t(STATUS_META[c.status]?.labelKey ?? 'common.dash'),
    c.priority,
    c.createdAtIso ? fmtDateTimeLocal(c.createdAtIso, locale) : c.createdAt,
    c.vetName || c.submittedBy || '',
    c.assignedReviewerId ? reviewerDisplay(c, t) : '',
    approvedAt(c) ? fmtDateTimeLocal(approvedAt(c), locale) : '',
  ])
  return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n'
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
