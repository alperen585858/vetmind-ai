import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { createTranslator } from '../../i18n'
import { summaryToVetCase } from '../../shared/lib/caseMapper'
import { AuthProvider } from '../../shared/auth/AuthContext'
import CaseDetail from './CaseDetailPage'

const patient = summaryToVetCase({
  case_id: 'case-navigation',
  patient_name: 'Pax',
  species: 'canine',
  modality: 'MR',
  anatomical_region: 'BRAIN',
  status: 'awaiting_review',
  created_at: '2026-11-23T10:00:00Z',
  unread_messages: 3,
})
vi.mock('../../shared/shell/AppContext', () => ({
  useApp: () => ({ role: 'vet', getCase: () => patient }),
}))
vi.mock('../../shared/shell/LocaleContext', () => ({
  useLocale: () => ({ locale: 'tr', t: createTranslator('tr') }),
}))

function renderCase(location: string) {
  return renderToStaticMarkup(createElement(StaticRouter, {
    location,
    children: createElement(AuthProvider, { children: createElement(CaseDetail) }),
  }))
}

it('renders the clinical overview for an old messages link even with unread messages', () => {
  const html = renderCase('/vakalar/case-navigation?tab=mesajlar')

  expect(html).toContain('id="case-panel-genel"')
  expect(html).toContain('> Özet<')
  expect(html).toContain('Görüntüler')
  expect(html).not.toContain('3 okunmamış mesaj')
  expect(html).not.toContain('>Mesajlar<')
  expect(html).not.toContain('>DICOM görüntüle<')
})

it('shows four tabs; an old history link opens Documents and history (#73)', () => {
  const html = renderCase('/vakalar/case-navigation?tab=gecmis')
  const tabs = [...html.matchAll(/role="tab"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*([^<]+)</g)].map((m) => m[1].trim())
  expect(tabs).toEqual(['Özet', 'Görüntüler', 'Rapor', 'Belgeler ve geçmiş'])
  expect(html).toContain('id="case-panel-belgeler"')
  expect(html).not.toContain('Diğer vaka modülleri')
  expect(html).not.toContain('Klinik Özete dön')
  // #69: the progress box is gone from the overview; the timeline lives on History.
  expect(html).not.toContain('Vaka ilerleme')
})

it('the overview shows translated modality/region and no status rows (#71)', () => {
  const html = renderCase('/vakalar/case-navigation')
  expect(html).toContain('MR · Beyin')
  expect(html).not.toContain('MR · BRAIN')
  expect(html).not.toContain('Study UID')
  expect(html).not.toContain('Sınıflandırma')
  expect(html).not.toContain('DICOM görüntüleyiciye git')
  expect(html).not.toContain('Durum Zaman Çizelgesi')
})
