import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

test('the modules page lists the models registered on the server, with their runs', async ({ page, request }, info) => {
  // One synthetic analysis so the demo models have recorded runs.
  const created = await request.post(`${API}/cases`, {
    data: { patient_name: `Inv-${Date.now().toString(36)}`, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Sentetik', scenario: 'conflicting' },
  })
  const id = (await created.json()).case_id as string
  expect((await request.post(`${API}/cases/${id}/analyze`)).ok()).toBeTruthy()

  await loginAs(page, 'admin@demo.local')
  await page.goto('/moduller')
  const table = page.getByRole('table', { name: 'Kayıtlı modeller' })
  await expect(table).toBeVisible({ timeout: 20_000 })
  // The server's registry, not the old made-up specialty cards.
  await expect(page.getByText('Kardiyoloji')).toHaveCount(0)
  await expect(page.getByText('TEMSİLÎ')).toHaveCount(0)
  const row = table.getByRole('row').filter({ hasText: 'mock-brain-mri-v1' })
  await expect(row.getByText('Mock', { exact: true })).toBeVisible()
  await expect(row.getByText(/\d+ yanıt/)).toBeVisible()
  await expect(page.getByText(/kayıtlı model · \d+ gerçek · \d+ açık/)).toBeVisible()
  await expect(page.getByText(/Klinik doğruluk kanıtı değildir/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('inventory.png'), fullPage: true })
})

test('when the model list cannot be loaded the page says so and offers a retry', async ({ page }) => {
  await page.route('**/models/readiness', (route) => route.fulfill({ status: 503, body: '{}' }))
  await loginAs(page, 'admin@demo.local')
  await page.goto('/moduller')
  await expect(page.getByRole('alert')).toContainText('Model listesi yüklenemedi.')
  await page.unroute('**/models/readiness')
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByRole('table', { name: 'Kayıtlı modeller' })).toBeVisible({ timeout: 20_000 })
})

test('a list that fails on retry is not left on screen as if it were current', async ({ page }) => {
  await page.route('**/models/review-summary', (route) => route.fulfill({ status: 503, body: '{}' }))
  await loginAs(page, 'admin@demo.local')
  await page.goto('/moduller')
  const table = page.getByRole('table', { name: 'Kayıtlı modeller' })
  await expect(table).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('status').filter({ hasText: 'Çalıştırma sayıları yüklenemedi' })).toBeVisible()
  await page.route('**/models/readiness', (route) => route.fulfill({ status: 503, body: '{}' }))
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByRole('alert')).toContainText('Model listesi yüklenemedi.')
  await expect(table).toHaveCount(0)
})
