import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** Synthetic thorax radiograph case, analyzed with the mock pipeline (no real model). */
async function seedCase(request: APIRequestContext): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/thorax_xr`, {
    multipart: {
      patient_name: `E2E-MARKS-${Date.now().toString(36)}`,
      species: 'canine',
      clinical_history: 'Synthetic kept-measurement E2E — not a real patient.',
    },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const ingestId = (await up.json()).ingest_id as string
  const conf = await request.post(`${API}/dicom/ingestions/${ingestId}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true },
  })
  expect(conf.ok(), await conf.text()).toBeTruthy()
  const caseId = (await conf.json()).case_id as string
  const an = await request.post(`${API}/cases/${caseId}/analyze`)
  expect(an.ok(), await an.text()).toBeTruthy()
  return caseId
}

test('a finished distance is kept on the case: it is still there after a reload and can be deleted', async ({ page, request }) => {
  const caseId = await seedCase(request)
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)

  const viewer = page.getByRole('application', { name: 'DICOM görüntüleyici' })
  const canvas = viewer.locator('canvas').first()
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  const list = page.locator('details').filter({ hasText: /Kayıtlı ölçümler/ })
  await expect(list).toContainText('Kayıtlı ölçümler (0)')

  await viewer.getByRole('button', { name: /^Mesafe/ }).click()
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()

  await expect(list).toContainText('Kayıtlı ölçümler (1)')
  await expect(list.getByTestId('viewer-mark')).toContainText('Mesafe')
  await expect(list.getByTestId('viewer-mark')).toContainText('Siz')

  // Reload: the mark comes back from the server and is drawn on its slice.
  await page.reload()
  await expect(viewer.locator('canvas').first()).toBeVisible({ timeout: 30_000 })
  await expect(list).toContainText('Kayıtlı ölçümler (1)')
  await expect(viewer.locator('[data-testid="saved-marks"] [data-mark-kind="distance"]')).toHaveCount(1)

  await list.getByRole('button', { name: 'Ölçümü sil' }).click()
  await expect(list).toContainText('Kayıtlı ölçümler (0)')
  await page.reload()
  await expect(list).toContainText('Kayıtlı ölçümler (0)')
})
