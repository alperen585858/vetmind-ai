import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createTranslator, loadLocale } from '../../i18n'
import type { BackendModelReadiness } from '../../shared/api'
import { ModelReadinessCard } from './ModelReadinessCard'

let locale: 'tr' | 'en' = 'tr'
vi.mock('../../shared/shell/LocaleContext', () => ({
  useLocale: () => ({ locale, t: createTranslator(locale) }),
}))
beforeAll(() => loadLocale('en'))

const model = (availability: string, over = {}) => ({
  model_id: `m-${availability}`, version: '1', species: [], modalities: ['MR'], body_regions: ['BRAIN'],
  input_requirements: ['metadata_only'], task_capabilities: ['structured_findings'], availability, source_kind: 'mock',
  allows_pixel_analysis: false, adapter_kind: 'mock', enabled: true, adapter_registered: true, description: '',
  resource_hint: '', timeout_s: 1, input_contract_id: '', output_schema_version: '1', blockers: [], ...over,
})
const readiness: BackendModelReadiness = {
  schema_version: '1', model_count: 5, enabled_count: 4, models_with_blockers: 1, pixel_analysis_default: false, note: 'server note',
  models: [
    model('available'), model('configured'), model('synthetic'),
    model('not_configured', { enabled: false, blockers: ['weights_path_missing', 'brand_new_code'] }),
    model('constructor', { source_kind: 'toString' }),
  ],
}
const html = (l: 'tr' | 'en') => {
  locale = l
  return renderToStaticMarkup(createElement(ModelReadinessCard, { readiness, error: null, loading: false }))
}

describe('ModelReadinessCard', () => {
  it('speaks Turkish', () => {
    const out = html('tr')
    for (const text of ['Yapay zekâ modelleri', 'Durum', 'klinik doğrulama anlamına gelmez', 'Kullanılabilir', 'Kurulmadı', 'kapalı', '4/5 model açık']) expect(out).toContain(text)
    expect(out).not.toMatch(/Readiness|Availability|Blockers|blockers=|pixel_default|pixels deny|disabled|server note/)
  })

  it('speaks English', () => {
    const out = html('en')
    for (const text of ['AI models', 'Status', 'does not mean clinical validation', 'Available', 'Not set up', '4 of 5 models are on']) expect(out).toContain(text)
    expect(out).not.toMatch(/[çğışöüÇĞİŞÖÜ]/)
  })

  it.each(['tr', 'en'] as const)('%s: keeps what is missing, shows an unknown state as it came, and no key names', (l) => {
    const out = html(l)
    expect(out).toContain(l === 'tr' ? 'Eksik: model dosyası yok, brand_new_code' : 'Missing: no model file, brand_new_code')
    expect(out).toContain('<span class="text-amber-800">constructor</span>')
    expect(out).toContain('v1 · toString')
    expect(out).not.toContain('modelCard')
  })

  it('says that it is loading or failed, and shows no table then', () => {
    locale = 'tr'
    const card = (error: string | null, loading: boolean) =>
      renderToStaticMarkup(createElement(ModelReadinessCard, { readiness: null, error, loading }))
    expect(card(null, true)).toContain('Modeller sorgulanıyor…')
    expect(card('Sunucu yok', false)).toContain('Sunucu yok')
    expect(card(null, true) + card('Sunucu yok', false)).not.toContain('<table')
  })
})
