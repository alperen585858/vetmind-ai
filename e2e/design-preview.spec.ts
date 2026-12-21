import { expect, test } from '@playwright/test'
import { loginAs, switchRole } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** The design trial belongs to one demo person; everybody else keeps today's screens. */
test('Dr. Tasarım sees the new design, also as the specialist', async ({ page }) => {
  await loginAs(page, 'tasarim@demo.local')
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await expect(page.getByText('Dr. Tasarım').first()).toBeVisible()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')

  await switchRole(page, /Uzman/i)
  await expect(page.getByText('Prof. Dr. Ahmet Demir').first()).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/kuyruk')
  await expect(page.getByRole('heading', { name: 'Radyolog İş Listesi' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
  await page.setViewportSize({ width: 320, height: 720 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
})

test('the vet who signs in after Dr. Tasarım keeps the current design', async ({ page }) => {
  await loginAs(page, 'tasarim@demo.local')
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await page.getByRole('button', { name: 'Çıkış yap' }).click()
  await loginAs(page, 'vet@demo.local')
  await expect(page.getByText('Dr. Tasarım')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-design')
})

test('saving settings as Dr. Tasarım does not rename the demo vet', async ({ page }) => {
  await loginAs(page, 'tasarim@demo.local')
  await page.goto('/ayarlar')
  await expect(page.getByLabel('Görünen ad')).toHaveValue('Dr. Tasarım')
  const toggle = page.getByRole('switch').first()
  await toggle.click()
  const sent = page.waitForRequest((r) => r.url().includes('/settings') && ['PUT', 'PATCH'].includes(r.method()))
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
  expect((await sent).postDataJSON().display_name).not.toBe('Dr. Tasarım')
  await expect(page.getByText('Dr. Tasarım').first()).toBeVisible()
  await toggle.click()
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
})

test('the unapproved AI draft is marked on wide and phone screens', async ({ page, request }) => {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: `E2E-DSG-${Date.now().toString(36)}`, species: 'canine', clinical_history: 'Synthetic design E2E.' },
  })
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true },
  })
  const caseId = (await conf.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()

  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, 'tasarim@demo.local')
  await switchRole(page, /Uzman/i)
  await expect(page.getByText('Prof. Dr. Ahmet Demir').first()).toBeVisible()
  await openExpertReviewForCase(page, caseId)
  const mark = page.getByText('AI taslağı. Uzman onayı yok.')
  await expect(mark).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(mark).toBeVisible()
})
