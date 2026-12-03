import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

test('performance card shows counts for demo models, no share, and says it is not proof', async ({ page, request }, info) => {
  const created = await request.post(`${API}/cases`, {
    data: { patient_name: `Perf-${Date.now().toString(36)}`, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Sentetik', scenario: 'conflicting' },
  })
  const id = (await created.json()).case_id as string
  expect((await request.post(`${API}/cases/${id}/analyze`)).ok()).toBeTruthy()
  const [entry] = await (await request.get(`${API}/cases/${id}/model-runs`)).json()
  for (const [i, run] of entry.runs.entries()) {
    const res = await request.post(`${API}/cases/${id}/model-decisions`, {
      data: { job_id: entry.job_id, kind: 'finding', run_id: run.run_id, finding_index: 0, verdict: i ? 'incorrect' : 'correct' },
    })
    expect(res.status()).toBe(201)
  }
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const table = page.getByRole('table', { name: 'Uzman kararlarına göre modeller' })
  await expect(table).toBeVisible({ timeout: 20_000 })
  const row = table.getByRole('row').filter({ hasText: 'mock-brain-mri-alt-v1' })
  await expect(row.getByText('DEMO (mock)')).toBeVisible()
  await expect(row.getByText('Gerçek model değil')).toBeVisible()
  await expect(page.getByText(/aşılması modelin doğru olduğunu kanıtlamaz/)).toBeVisible()
  await expect(page.getByText(/ortak vaka/).first()).toBeVisible()
  // Not filed under the reference-report accuracy section.
  const headings = await page.getByRole('heading', { level: 2 }).allTextContents()
  expect(headings).toContain('Uzman kararları (klinik doğruluk ölçümü değildir)')
  await table.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('demo.png') })
})

test('a real model below the minimums shows no share; above them a share with its interval', async ({ page }, info) => {
  const model = (over: object) => ({
    model_id: 'real-a', model_version: '1.0', source: 'real', outcomes: { findings: 40, failed: 2, timed_out: 1 }, median_duration_ms: 48_200,
    reviewed_cases: 12, fully_reviewed_cases: 11, reviewers: 2, missed_records: 4,
    verdicts: { correct: 24, partially_correct: 5, incorrect: 6, not_assessable: 2, disputed: 1, undecided: 0 },
    correct_share: 0.686, correct_share_ci95: [0.52, 0.814], ...over,
  })
  await page.route('**/api/v1/models/review-summary', (route) =>
    route.fulfill({
      json: {
        min_decided_for_rate: 35, min_cases_for_rate: 12, clinical_evidence: false, pairs: [],
        models: [
          model({}),
          model({ model_id: 'real-b', reviewed_cases: 3, correct_share: null, correct_share_ci95: null }),
          model({ model_id: 'odd-c', source: 'mismatch', correct_share: null, correct_share_ci95: null }),
        ],
      },
    }),
  )
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const table = page.getByRole('table', { name: 'Uzman kararlarına göre modeller' })
  await expect(table.getByText('%69 (%52–%81)')).toHaveCount(1)
  await expect(table.getByText('Veri yetersiz')).toHaveCount(1)
  await expect(table.getByText('Kaynak bilgisi çelişkili')).toBeVisible()
  await expect(page.getByText(/en az 35 karar ve 12 vaka/)).toBeVisible()
  await table.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('real.png') })
  await page.setViewportSize({ width: 390, height: 800 })
  await table.scrollIntoViewIfNeeded()
  // The charts on this page resize a moment after the window does.
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
    .toBeTruthy()
  await page.screenshot({ path: info.outputPath('narrow.png') })
})
