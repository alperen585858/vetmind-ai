import { describe, expect, it } from 'vitest'
import type { ReportTemplate } from '../../../shared/api'
import type { ReportSections } from '../../../shared/types'
import { applyTemplate, suggestedTemplate, templateSectionsFrom, templatesForStudy } from './ReportTemplates'

const report = (over: Partial<ReportSections> = {}): ReportSections =>
  ({ klinikOzet: 'Öykü', bulgular: 'AI bulguları', degerlendirme: '', ayiriciTanilar: '', oneriler: 'Kontrol', ...over }) as ReportSections

const tpl = (template_id: string, modality: string | null, region: string | null): ReportTemplate => ({
  template_id,
  name: template_id,
  modality,
  region,
  sections: { bulgular: 'x' },
})

describe('report templates', () => {
  it('writes only the sections the template has text for', () => {
    const next = applyTemplate(report(), {
      template_id: 't',
      name: 'Normal toraks',
      sections: { bulgular: ' Kardiyak silüet normal. ', degerlendirme: 'Normal toraks.', oneriler: '   ' },
    })
    expect(next.bulgular).toBe('Kardiyak silüet normal.')
    expect(next.degerlendirme).toBe('Normal toraks.')
    expect(next.klinikOzet).toBe('Öykü')
    expect(next.oneriler).toBe('Kontrol')
  })

  it('offers exact matches first, hides other study types', () => {
    const all = [tpl('any', null, null), tpl('mr-brain', 'MR', 'BRAIN'), tpl('xray', 'XRAY', null), tpl('mr', 'MR', null)]
    expect(templatesForStudy(all, { modality: 'MR', region: 'BRAIN' }).map((x) => x.template_id)).toEqual([
      'mr-brain',
      'mr',
      'any',
    ])
    expect(templatesForStudy(all, {}).map((x) => x.template_id)).toEqual(['mr-brain', 'xray', 'mr', 'any'])
  })

  it('suggests the one template made for exactly this study, and nothing when it is not clear', () => {
    const all = [tpl('any', null, null), tpl('mr-brain', 'MR', 'BRAIN'), tpl('mr', 'MR', null)]
    expect(suggestedTemplate(all, { modality: 'MR', region: 'BRAIN' })?.template_id).toBe('mr-brain')
    expect(suggestedTemplate(all, { modality: 'MR' })).toBeNull()
    expect(suggestedTemplate(all, { modality: 'CT', region: 'BRAIN' })).toBeNull()
    expect(suggestedTemplate([...all, tpl('mr-brain-2', 'MR', 'BRAIN')], { modality: 'MR', region: 'BRAIN' })).toBeNull()
  })

  it('saves only filled sections, nothing from an empty report', () => {
    expect(templateSectionsFrom(report())).toEqual({ klinikOzet: 'Öykü', bulgular: 'AI bulguları', oneriler: 'Kontrol' })
    expect(templateSectionsFrom(report({ klinikOzet: ' ', bulgular: '', oneriler: '' }))).toBeNull()
  })
})
