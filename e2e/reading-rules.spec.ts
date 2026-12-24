import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const tally = (right: number, sentences: number, reversed = 0, missed = 0, invented = 0) => ({
  sentences, right, reversed, missed, invented,
})

const RESULT = {
  latest: { file: 'reading-rules-2.json', created_at: '2026-12-24T12:00:00Z', label: 'sonra', readings: 40, right: 38, reversed: 1 },
  previous: { file: 'reading-rules-1.json', created_at: '2026-12-24T11:00:00Z', label: 'önce', readings: 40, right: 34, reversed: 3 },
  sentences: 10,
  sentences_all_right: 8,
  aspects: [
    { aspect: 'midline', label_tr: 'Orta hat kayması', tally: tally(9, 10, 1), accuracy: 0.9 },
    { aspect: 'symmetry', label_tr: 'Lateral ventrikül simetrisi', tally: tally(10, 10), accuracy: 1 },
    { aspect: 'size', label_tr: 'Ventrikül boyutu', tally: tally(10, 10), accuracy: 1 },
    { aspect: 'wider_side', label_tr: 'Geniş taraf', tally: tally(9, 10, 0, 1), accuracy: 0.9 },
  ],
  groups: [
    { group: 'orta-hat-olumsuz-fiil', sentences: 5, wrong_sentences: 1, tally: tally(19, 20, 1) },
    { group: 'ventrikul-asimetri-taraf', sentences: 5, wrong_sentences: 1, tally: tally(19, 20, 0, 1) },
  ],
  misses: [
    { line: 7, group: 'orta-hat-olumsuz-fiil', text: 'Orta hat yer değiştirmemiş.', aspect: 'midline', expected: 'kayma yok', got: 'kayma var', outcome: 'reversed' },
    { line: 9, group: 'ventrikul-asimetri-taraf', text: 'Sağ lateral ventrikül soldan daha geniş.', aspect: 'wider_side', expected: 'sağ daha geniş', got: '-', outcome: 'missed' },
  ],
  misses_total: 2,
}

test('the reading-rules card shows each aspect, names reversed readings and compares with the one before', async ({ page }, info) => {
  await page.route('**/api/v1/models/reading-rules/latest', (route) => route.fulfill({ json: RESULT }))
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const card = page.getByTestId('reading-rules')
  const table = card.getByRole('table', { name: 'Okuma kuralları karnesi' })
  await expect(table).toBeVisible({ timeout: 20_000 })
  await expect(card.getByText(/gerçek vakalarda doğruluk değildir/)).toBeVisible()
  const rows = table.locator('tbody tr')
  await expect(rows.nth(0)).toContainText('Lateral ventrikül simetrisi')
  await expect(rows.nth(3)).toContainText('Orta hat kayması')
  await expect(rows.nth(3)).toContainText('9/10')
  await expect(card.getByText(/\+10 puan; tersine okuma 3 → 1/)).toBeVisible()
  await expect(card.getByText('Tersine okunanlar (en tehlikelisi)')).toBeVisible()
  await expect(card.getByText(/“Orta hat yer değiştirmemiş\.” — Orta hat kayması: beklenen kayma yok, okunan kayma var/)).toBeVisible()
  await expect(card.getByText('orta-hat-olumsuz-fiil: 1/5 cümle')).toBeVisible()
  await card.getByText('Hatalı okumalar (2/2)').click()
  await expect(card.getByText(/beklenen sağ daha geniş, okunan okuma yok/)).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('reading-rules.png') })
})

test('a scorecard of both languages lists Turkish and English and keeps both misses of the same line', async ({ page }) => {
  const twoLanguages = {
    ...RESULT,
    languages: [
      { language: 'tr', sentences: 6, sentences_all_right: 5, tally: tally(23, 24, 1) },
      { language: 'en', sentences: 4, sentences_all_right: 3, tally: tally(15, 16, 0, 1) },
    ],
    misses: [
      ...RESULT.misses,
      { line: 9, language: 'en', group: 'en-ventricle-wider-side', text: 'The right lateral ventricle is wider.', aspect: 'wider_side', expected: 'sağ daha geniş', got: '-', outcome: 'missed' },
    ],
    misses_total: 3,
  }
  await page.route('**/api/v1/models/reading-rules/latest', (route) => route.fulfill({ json: twoLanguages }))
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const card = page.getByTestId('reading-rules')
  const languages = card.getByRole('list', { name: 'Dillere göre' })
  await expect(languages).toBeVisible({ timeout: 20_000 })
  await expect(languages.getByRole('listitem').nth(0)).toHaveText('Türkçe: 6 cümle, 23/24 doğru okuma (%95.8), tersine 1')
  await expect(languages.getByRole('listitem').nth(1)).toHaveText('İngilizce: 4 cümle, 15/16 doğru okuma (%93.8), tersine 0')
  await card.getByText('Hatalı okumalar (3/3)').click()
  await expect(card.getByText(/“Sağ lateral ventrikül soldan daha geniş\.”/)).toBeVisible()
  await expect(card.getByText(/“The right lateral ventricle is wider\.”/)).toBeVisible()
})

test('before the first scorecard the card says so; a failed request offers a retry that works', async ({ page }) => {
  let state: 'empty' | 'fail' | 'ok' = 'fail'
  await page.route('**/api/v1/models/reading-rules/latest', (route) =>
    state === 'fail'
      ? route.fulfill({ status: 500, json: { detail: { code: 'reading_rules_unreadable', message: 'x' } } })
      : state === 'empty'
        ? route.fulfill({ status: 204, body: '' })
        : route.fulfill({ json: { ...RESULT, previous: null, misses: [], misses_total: 0, aspects: RESULT.aspects.map((a) => ({ ...a, tally: tally(10, 10) })) } }),
  )
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const card = page.getByTestId('reading-rules')
  await expect(card.getByRole('alert')).toContainText('Karne yüklenemedi.', { timeout: 20_000 })
  state = 'empty'
  await card.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(card.getByText(/Henüz karne yok/)).toBeVisible()
  state = 'ok'
  await page.reload()
  await expect(card.getByText('Tersine okunan cümle yok.')).toBeVisible({ timeout: 20_000 })
  await expect(card.getByText(/puan; tersine okuma/)).toHaveCount(0)
})
