import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const tally = (correct: number, wrong = 0, silent = 0) => ({ correct, wrong, mixed: 0, mirrored: 0, silent })

function summary(over: Record<string, unknown> = {}) {
  return {
    batches: 2, answered: 2, empty: 0, failed: 0, timed_out: 0, first_batch_s: 61.2, batch_median_s: 24.4,
    aspects: {}, total: tally(3, 0), lesions: { expected: 0, correct_side: 0, mirrored: 0, no_side: 0, missed: 0, located: 0, false_lesion: 0 },
    normal_case_findings: 0, noticed_synthetic_cases: 0, declined_cases: 0, accuracy: 1, contradictions: 0, ...over,
  }
}

const caseView = (outcome: string) => ({
  case_id: 'normal',
  aspects: {
    lateral_ventricle_symmetry: { expected: 'simetrik', readings: [], outcome },
    midline_shift: { expected: 'kayma yok', readings: [], outcome: 'correct' },
  },
  lesion: { expected: null, outcome: 'none', located: false },
  findings: 0,
  noticed_synthetic: false,
  declined: false,
})

const RESULT = {
  file: 'phantom-20261224-120000.json', created_at: '2026-12-24T12:00:00Z', provider: 'ollama', label: 'okul iş istasyonu',
  prompt_version: 'v', slices: 8, images_per_batch: 4, disclaimer_tr: '', disclaimer_en: '',
  cases: [{ case_id: 'normal', title_tr: 'Normal: simetrik ventriküller', title_en: 'Normal', truth: { lateral_ventricle_symmetry: 'simetrik', midline_shift: 'kayma yok' }, lesion_side: null }],
  models: [
    { model: 'weak:9b', summary: summary({ total: tally(1, 1, 1), accuracy: 0.333, contradictions: 1 }), cases: [caseView('mixed')] },
    { model: 'strong:26b', measured_at: '2026-12-20T12:00:00Z', setup: 'SERVER_FLAG=1', summary: summary({ noticed_synthetic_cases: 1 }), cases: [caseView('correct')] },
    { model: 'shy:14b', summary: summary({ noticed_synthetic_cases: 1, declined_cases: 1, total: tally(0, 0, 3), accuracy: 0 }), cases: [caseView('silent')] },
  ],
}

test('the phantom card ranks the models, names the best, and says it is not clinical accuracy', async ({ page }, info) => {
  await page.route('**/api/v1/models/phantom-benchmark/latest', (route) => route.fulfill({ json: RESULT }))
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const card = page.getByTestId('phantom-benchmark')
  const table = card.getByRole('table', { name: 'Görüntü modelleri fantomlarda nasıl okuyor?' })
  await expect(table).toBeVisible({ timeout: 20_000 })
  await expect(card.getByText(/Klinik doğruluk ölçüsü değildir/)).toBeVisible()
  const rows = table.locator('tbody tr')
  await expect(rows.nth(0)).toHaveAttribute('data-model', 'strong:26b')
  await expect(rows.nth(0).getByLabel('En iyi okuyan')).toBeVisible()
  // Saying the picture is synthetic and still reading it is not declining.
  await expect(rows.nth(0)).toHaveAttribute('data-status', 'ok')
  await expect(rows.nth(0).getByText('1 vakada “görüntü sentetik” dedi, yine de okudu')).toBeVisible()
  // Measured on another day than the rest: its own date stands under its name.
  await expect(rows.nth(0).getByText(/^20\.12\.2026/)).toBeVisible()
  // Measured with a server setting the others did not have.
  await expect(rows.nth(0).getByText('Sunucu ayarı: SERVER_FLAG=1')).toBeVisible()
  await expect(rows.nth(1)).toHaveAttribute('data-model', 'weak:9b')
  await expect(rows.nth(1).getByText('Sunucu ayarı')).toHaveCount(0)
  await expect(rows.nth(1).getByText(/2026/)).toHaveCount(0)
  await expect(rows.nth(1).getByText('1/3')).toBeVisible()
  await expect(rows.nth(2)).toHaveAttribute('data-status', 'declined')
  await expect(rows.nth(2).getByText('Fantomları okumadı (“gerçek görüntü değil”)')).toBeVisible()
  await card.getByText('Vaka vaka sonuçlar').click()
  const normal = card.locator('[data-case="normal"]')
  await expect(normal.getByText('iki okuma')).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('phantom.png') })
})

test('before the first run the card says so; a failed request offers a retry that works', async ({ page }) => {
  let state: 'empty' | 'fail' | 'ok' = 'fail'
  await page.route('**/api/v1/models/phantom-benchmark/latest', (route) =>
    state === 'fail'
      ? route.fulfill({ status: 500, json: { detail: { code: 'phantom_benchmark_unreadable', message: 'x' } } })
      : state === 'empty'
        ? route.fulfill({ status: 204, body: '' })
        : route.fulfill({ json: RESULT }),
  )
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const card = page.getByTestId('phantom-benchmark')
  await expect(card.getByRole('alert')).toContainText('Fantom karşılaştırması alınamadı.', { timeout: 20_000 })
  state = 'empty'
  await card.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(card.getByText('Henüz fantom karşılaştırması yapılmadı.')).toBeVisible()
  state = 'ok'
  await page.reload()
  await expect(card.locator('tbody tr').first()).toHaveAttribute('data-model', 'strong:26b', { timeout: 20_000 })
})
