import { beforeAll, describe, expect, it } from 'vitest'
import { loadLocale, loadTranslations, translate } from '../../i18n'
import { draftToSections } from '../api'
import { parseWarning, parseWarnings, splitCitations } from './grounding'

beforeAll(async () => {
  await Promise.all([loadTranslations(), loadLocale('en')])
})

// One warning per check, as the backend writes it (app/llm/grounding.py, consistency.py, image_side.py).
const EVERY_CHECK = [
  'Grounding: impression cites or copies prompt guidance ("[L1]") — expert lessons and style examples are not sources; remove it.',
  'Consistency: findings calls a structure normal ("Beyin sapı olağan.") that the image reading did not assess — verify on the images.',
  'Consistency: impression states an uncertain finding as certain ("Kitle vardır [F1].").',
  'Consistency: impression says right ("Kitle [F1].") but the cited finding is on the left side — verify on the images.',
  'Consistency: findings names level L4–L5 ("Disk [F1].") that no finding reports (findings: T13-L1) — verify on the images.',
  'Consistency: findings gives a size of 12 mm ("Kitle [F1].") that no finding measures (findings: 8 mm) — verify on the images.',
  'Consistency: technique names another species ("MR.") but the patient is a dog.',
  'Consistency: impression gives another sex ("Kitle.") but the case record says female.',
  'Consistency: findings has an English sentence ("There is mild edema.") in a Turkish draft.',
  'Consistency: impression reports a disc herniation or cord compression ("Disk [F1].") but no imaging finding describes one — verify on the images.',
  'Consistency: impression predicts a clinical exam result or prognosis ("Prognoz iyi.") — verify.',
  'Consistency: the draft calls the ventricles both asymmetric ("A.") and symmetric ("B.").',
  'Grounding: impression contains a definitive diagnosis statement ("Kesin"); drafts must keep findings hedged.',
  'Grounding: impression states one of two opposite readings alone: "Simetrik [F2]." — other slices read it the other way (F1); give both readings.',
  'Grounding: impression gave one of two opposite readings; the draft now gives both instead of: "Simetrik [F2]."',
  'Grounding: 1 uncited statement(s) in impression: "A".',
  'Grounding: 1 differential(s) without citation: "Gliom".',
  'Grounding: findings cites unknown reference(s) S4 — not in the findings/passages given to the model.',
  'Grounding: impression has a safety alert line, but no DICOM header check raised one — the model wrote it; verify or remove it.',
  'Grounding: findings had a safety alert no DICOM header check raised; it was removed from the draft: "Kilo."',
  'Grounding: imaging finding(s) not mentioned in the draft: F2 (find-2).',
  'Grounding: model left section(s) empty: findings — placeholder or auto-listed findings were inserted; write these sections manually.',
  "Image check: finding F1 says left but its marked region is on the patient's right side — verify.",
  'Verification: impression sentence is contradicted (wrong_location): "Kitle." — not.',
]

describe('parseWarning', () => {
  it.each(EVERY_CHECK)('explains it in the reader\'s language: %s', (raw) => {
    const tr = parseWarning(raw)
    const en = parseWarning(raw, (key, params) => translate('en', key, params))
    expect(tr.kind).not.toBe('system')
    expect(en.kind).toBe(tr.kind)
    expect(en.title).not.toBe(tr.title)
    for (const w of [tr, en]) expect(`${w.title} ${w.section ?? ''} ${w.detail}`).not.toMatch(/draftWarnings|\{\w+\}/)
    expect(`${en.title} ${en.section ?? ''}`).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/)
  })

  it('shows a quoted sentence as written, also with a dollar sign', () => {
    expect(parseWarning('Consistency: technique names another species ("Kedi $& MR.") but the patient is a dog.').detail).toContain('“Kedi $& MR.”')
  })

  it('maps backend grounding warnings to Turkish categories', () => {
    expect(parseWarning('Grounding: 2 uncited statement(s) in impression: "A"; "B".')).toMatchObject({
      kind: 'uncited',
      title: '2 kaynaksız ifade',
      section: 'Değerlendirme',
      detail: '"A"; "B"',
    })
    expect(
      parseWarning('Grounding: findings cites unknown reference(s) S4, F9 — not in the findings/passages given to the model.'),
    ).toMatchObject({ kind: 'unknown_ref', section: 'Bulgular', detail: 'S4, F9 modele verilen bulgu/kaynak listesinde yok.' })
    expect(
      parseWarning('Grounding: impression contains a definitive diagnosis statement ("Kesin tanı"); drafts must keep findings hedged.'),
    ).toMatchObject({ kind: 'overclaim', title: 'Kesin tanı ifadesi', section: 'Değerlendirme' })
    expect(parseWarning('Grounding: imaging finding(s) not mentioned in the draft: F2 (find-2).')).toMatchObject({
      kind: 'omitted',
      detail: 'F2 (find-2)',
    })
    expect(parseWarning('Structured findings originated from a MOCK imaging adapter.').kind).toBe('system')
    expect(parseWarning('Grounding: 1 differential(s) without citation: "Gliom".')).toMatchObject({
      kind: 'uncited',
      title: '1 dayanaksız ayırıcı tanı',
      section: 'Ayırıcı tanılar',
    })
    expect(
      parseWarning('Grounding: model left section(s) empty: findings, impression — placeholder or auto-listed findings were inserted; write these sections manually.'),
    ).toMatchObject({ kind: 'omitted', detail: 'Bulgular, Değerlendirme — yer tutucu metin ya da otomatik bulgu listesi eklendi; bu bölümleri elle yazın.' })
    expect(parseWarning('Grounding: differentials cites unknown reference(s) S7 — not in the findings/passages given to the model.')).toMatchObject({
      kind: 'unknown_ref',
      section: 'Ayırıcı tanılar',
    })
  })

  it('says in plain words that a made-up safety alert was removed', () => {
    const w = parseWarning(
      'Grounding: findings had a safety alert no DICOM header check raised; it was removed from the draft: "Klinik öykü eksiktir."',
    )
    expect(w).toMatchObject({ kind: 'omitted', title: 'Uydurma güvenlik uyarısı çıkarıldı', section: 'Bulgular' })
    expect(w.detail).toContain('Çıkarılan metin: Klinik öykü eksiktir.')
    expect(
      parseWarning('Grounding: impression has a safety alert line, but no DICOM header check raised one — the model wrote it; verify or remove it.'),
    ).toMatchObject({ kind: 'omitted', title: 'Dayanağı olmayan güvenlik uyarısı', section: 'Değerlendirme' })
  })

  it('maps consistency warnings', () => {
    expect(
      parseWarning(
        'Consistency: impression reports a disc herniation or cord compression ("L4–L5 disk herniasyonu [F1].") but no imaging finding describes one — verify on the images.',
      ),
    ).toMatchObject({ kind: 'overclaim', title: 'Bulgularda olmayan disk basısı', section: 'Değerlendirme' })
    const w = parseWarning(
      'Consistency: the draft calls the ventricles both asymmetric ("Ventriküller asimetrik [F1].") and symmetric ("Ventriküller simetrik.").',
    )
    expect(w).toMatchObject({ kind: 'overclaim', title: 'Taslak kendisiyle çelişiyor' })
    expect(w.detail).toContain('ventriküller bir yerde asimetrik')
  })

  it('maps side and level mix-ups', () => {
    const side = parseWarning(
      'Consistency: impression says right ("Sağ frontal lobda kitle [F1].") but the cited finding is on the left side — verify on the images.',
    )
    expect(side).toMatchObject({ kind: 'overclaim', title: 'Taraf karışıklığı', section: 'Değerlendirme' })
    expect(side.detail).toContain('cümlede sağ yazıyor, dayandığı bulgu sol tarafta')
    const level = parseWarning(
      'Consistency: findings names level L4–L5 ("L4–L5 disk ekstrüzyonu [F1].") that no finding reports (findings: T13-L1) — verify on the images.',
    )
    expect(level).toMatchObject({ kind: 'overclaim', title: 'Bulgularda olmayan seviye', section: 'Bulgular' })
    expect(level.detail).toContain('L4–L5 seviyesi bulgularda yok (bulgular: T13-L1)')
  })

  it('maps a finding whose box is on the other side of the image', () => {
    const w = parseWarning(
      "Image check: finding F2 says right but its marked region is on the patient's left side of the image (DICOM orientation) — verify on the images.",
    )
    expect(w).toMatchObject({ kind: 'overclaim', title: 'Görüntüde taraf uyuşmuyor' })
    expect(w.detail).toContain('F2 bulgusu sağ tarafta deniyor, ama işaretlediği bölge görüntüde hastanın sol tarafında')
  })

  it('maps an English sentence left in a Turkish draft', () => {
    expect(
      parseWarning('Consistency: findings has an English sentence ("There is mild edema.") in a Turkish draft.'),
    ).toMatchObject({ kind: 'uncited', title: 'İngilizce kalmış cümle', section: 'Bulgular' })
  })

  it('maps size, species and sex mix-ups', () => {
    const size = parseWarning(
      'Consistency: impression gives a size of 2 cm ("2 cm kitle [F1].") that no finding measures (findings: 12 x 8 mm) — verify on the images.',
    )
    expect(size).toMatchObject({ title: 'Bulgularda olmayan ölçü', section: 'Değerlendirme' })
    expect(size.detail).toContain('2 cm ölçüsü bulgularda yok (bulgular: 12 x 8 mm)')
    const species = parseWarning('Consistency: technique names another species ("Kedi, beyin MR.") but the patient is a dog.')
    expect(species).toMatchObject({ title: 'Yanlış tür', section: 'Teknik' })
    expect(species.detail).toContain('hasta bir köpek')
    const sex = parseWarning('Consistency: impression gives another sex ("Erkek köpekte kitle.") but the case record says female.')
    expect(sex).toMatchObject({ title: 'Yanlış cinsiyet' })
    expect(sex.detail).toContain('vaka kaydında hasta dişi')
  })

  it('maps verifier verdicts', () => {
    expect(
      parseWarning('Verification: impression sentence is contradicted (overstated_certainty): "Kesin meningiom [F1]." — Bulgu şüpheli.'),
    ).toMatchObject({
      kind: 'overclaim',
      title: 'Kanıtla çelişen ifade · abartılmış kesinlik',
      section: 'Değerlendirme',
      detail: '“Kesin meningiom [F1].” — Bulgu şüpheli.',
    })
    expect(parseWarning('Verification: findings sentence is partially_supported (unsupported_claim): "Kitle ve ödem [F1]."')).toMatchObject({
      kind: 'uncited',
      title: 'Kısmen desteklenen ifade',
      detail: '“Kitle ve ödem [F1].”',
    })
  })

  it('sorts the most serious issues first', () => {
    const kinds = parseWarnings([
      'Report source is MOCK.',
      'Grounding: imaging finding(s) not mentioned in the draft: F2 (x).',
      'Grounding: impression contains a certainty statement ("kesinlikle"); drafts must keep findings hedged.',
    ]).map((w) => w.kind)
    expect(kinds).toEqual(['overclaim', 'omitted', 'system'])
  })
})

describe('splitCitations', () => {
  it('splits text and grouped markers', () => {
    expect(splitCitations('Kitle [F1]. Meningiom olası [F1, S2].')).toEqual([
      { type: 'text', value: 'Kitle ' },
      { type: 'cite', aliases: ['F1'] },
      { type: 'text', value: '. Meningiom olası ' },
      { type: 'cite', aliases: ['F1', 'S2'] },
      { type: 'text', value: '.' },
    ])
    expect(splitCitations('Atıf yok [X1].')).toEqual([{ type: 'text', value: 'Atıf yok [X1].' }])
  })
})

describe('draftToSections differentials', () => {
  it('lists LLM differentials with likelihood and citations', () => {
    const section = { text: 't', cited_finding_ids: [] }
    const sections = draftToSections({
      report_id: 'r',
      case_id: 'c',
      status: 'draft',
      synthetic: true,
      clinically_validated: false,
      generation: { provider_id: 'p', model_id: 'm', model_version: 'v', generated_at: '' },
      technique: section,
      findings: section,
      impression: section,
      recommendations: section,
      validation_warnings: [],
      differentials: [
        { name: 'Meningiom', likelihood: 'high', supporting: [], against: [], citations: ['F1', 'S2'], finding_ids: [] },
        { name: 'Gliom', likelihood: 'low', supporting: [], against: [], citations: [], finding_ids: [] },
      ],
    })
    expect(sections.ayiriciTanilar).toBe('1. Meningiom — Yüksek olasılık [F1, S2]\n2. Gliom — Düşük olasılık')
  })
})
