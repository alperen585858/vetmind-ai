import { describe, expect, it } from 'vitest'
import { createTranslator } from '../../../i18n'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { casesToCsv, csvCell } from './caseCsv'

describe('case CSV export', () => {
  it('neutralises spreadsheet formulas and quotes separators', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+90 555')).toBe("'+90 555")
    expect(csvCell('-1')).toBe("'-1")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('Pax; Golden')).toBe('"Pax; Golden"')
    expect(csvCell('iki\nsatır')).toBe('"iki\nsatır"')
    expect(csvCell(null)).toBe('')
    expect(csvCell('Pax')).toBe('Pax')
  })

  it('writes a header and one row per case, Excel-ready', () => {
    const t = createTranslator('tr')
    const c = summaryToVetCase({
      case_id: 'case-csv',
      patient_name: '=cmd',
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      status: 'awaiting_review',
      created_at: '2026-11-23T10:05:00Z',
      assigned_reviewer_id: 'ayse@clinic.test',
      assigned_reviewer_name: 'Dr. Ayşe Kaya',
      series_count: 1,
      instance_count: 1,
    })
    const csv = casesToCsv([c], t, 'tr')
    expect(csv.startsWith('﻿')).toBe(true)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[0].split(';')[0]).toBe('Vaka no')
    const cells = lines[1].split(';')
    expect(cells[1]).toBe("'=cmd")
    expect(cells[2]).toBe('Köpek')
    expect(cells[5]).toBe('MR')
    expect(cells).toContain('Dr. Ayşe Kaya')
    expect(cells[9]).toContain('23 Kas 2026')
  })
})
