import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

/** Issue #295 — printing stays off while the chosen version is not the one on screen. */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

test('a version that fails to load cannot be printed; retry brings it back', async ({ page, request }) => {
  const created = await request.post(`${API}/cases`, {
    data: {
      patient_name: `Surum-${Date.now().toString(36)}`,
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      scenario: 'brain_mri_suspected',
      clinical_history: 'Synthetic version-print E2E.',
    },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const caseId = (await created.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()
  const review = (action: string, extra: object = {}) =>
    request.post(`${API}/cases/${caseId}/review`, { data: { reviewer_id: 'expert-demo', action, ...extra } })
  expect((await review('approve')).ok()).toBeTruthy()
  expect((await review('request_revision', { comment: 'v2 için netleştirin' })).ok()).toBeTruthy()
  expect((await review('approve')).ok()).toBeTruthy()

  await loginAsVet(page)
  await page.goto(`/raporlar/${caseId}`)
  const print = page.getByRole('button', { name: 'Yazdır', exact: true })
  await expect(print).toBeEnabled({ timeout: 25_000 })

  let failing = true
  await page.route(`**/cases/${caseId}/report/versions/1`, (route) =>
    failing ? route.fulfill({ status: 503, body: '{"detail":"down"}' }) : route.continue(),
  )
  await page.getByRole('button', { name: 'Önceki (v1)' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'v1 yüklenemedi' })).toBeVisible()
  await expect(print).toBeDisabled()
  await expect(page.getByRole('button', { name: 'PDF indir' })).toBeDisabled()

  failing = false
  await page.getByRole('alert').filter({ hasText: 'v1 yüklenemedi' }).getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(print).toBeEnabled()
  await expect(page.getByRole('alert').filter({ hasText: 'v1 yüklenemedi' })).toHaveCount(0)
})
