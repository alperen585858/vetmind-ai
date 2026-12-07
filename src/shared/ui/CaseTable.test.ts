import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { createTranslator } from '../../i18n'
import { summaryToVetCase } from '../lib/caseMapper'
import { CaseTable, caseOpenPath } from './CaseTable'

vi.mock('../shell/LocaleContext', () => ({
  useLocale: () => ({ locale: 'tr', t: createTranslator('tr') }),
}))

it('approved cases open the approved report; others the case detail', () => {
  expect(caseOpenPath({ id: 'case-1', status: 'onaylandi' })).toBe('/raporlar/case-1')
  expect(caseOpenPath({ id: 'case-2', status: 'uzman_incelemesinde' })).toBe('/vakalar/case-2')
})

it('lists cases without Study/Analysis columns or a View button, with the expert name (#77)', () => {
  const row = summaryToVetCase({
    case_id: 'case-table',
    patient_name: 'Pax',
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status: 'awaiting_review',
    created_at: '2026-11-23T10:00:00Z',
    assigned_reviewer_id: 'ayse@clinic.test',
    assigned_reviewer_name: 'Dr. Ayşe Kaya',
    series_count: 1,
    instance_count: 2,
  })
  const html = renderToStaticMarkup(
    createElement(StaticRouter, { location: '/vakalar', children: createElement(CaseTable, { cases: [row] }) }),
  )
  expect(html).toContain('Dr. Ayşe Kaya')
  expect(html).not.toContain('>ayse<')
  expect(html).not.toContain('>Study<')
  expect(html).not.toContain('>Analiz<')
  expect(html).not.toContain('2 görüntü')
  expect(html).not.toContain('Görüntüle')
  expect(html).toContain('Aç')
})

it('shows the submission date with the local time, under the status below 2xl', () => {
  const row = summaryToVetCase({
    case_id: 'case-date',
    patient_name: 'Pax',
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status: 'awaiting_review',
    created_at: '2026-11-23T10:05:00Z',
    series_count: 1,
    instance_count: 1,
  })
  expect(row.createdAtIso).toBe('2026-11-23T10:05:00Z')
  const html = renderToStaticMarkup(
    createElement(StaticRouter, { location: '/vakalar', children: createElement(CaseTable, { cases: [row] }) }),
  )
  const local = new Date('2026-11-23T10:05:00Z')
  const clock = `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`
  expect(html).toContain(`· ${clock}`)
  // Once in the 2xl-only column and once under the status badge.
  expect(html.split(`· ${clock}`).length - 1).toBe(2)
  expect(html).toContain('2xl:hidden')
})
