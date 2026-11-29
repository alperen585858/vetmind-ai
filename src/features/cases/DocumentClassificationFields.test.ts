import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { createTranslator } from '../../i18n'
import { DocumentClassificationFields } from './DocumentClassificationFields'
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ locale: 'tr', t: createTranslator('tr') }) }))
it('renders optional translated choices and warns about an unknown region', () => {
  const html = renderToStaticMarkup(createElement(DocumentClassificationFields, {
    modality: 'OTHER', region: 'UNKNOWN', onModality: () => {}, onRegion: () => {},
  }))
  expect(html).toContain('Çekim türü (isteğe bağlı)')
  expect(html).toContain('Bölge seçilmezse kaynak filtresi çalışmaz.')
  for (const value of ['BRAIN', 'CERVICAL', 'THORAX', 'THORACOLUMBAR', 'OTHER']) expect(html).toContain(`value="${value}"`)
  expect(html).toContain('Beyin')
  expect(html).toContain('Röntgen')
})
it('retains a selected region without the unknown-region warning', () => {
  const html = renderToStaticMarkup(createElement(DocumentClassificationFields, {
    modality: 'MR', region: 'THORACOLUMBAR', onModality: () => {}, onRegion: () => {}, disabled: true,
  }))
  expect(html).toContain('value="THORACOLUMBAR" selected=""')
  expect(html).not.toContain('Bölge seçilmezse')
  expect(html).toContain('disabled=""')
})
