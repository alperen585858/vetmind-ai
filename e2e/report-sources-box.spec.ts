import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** Synthetic brain MR case, analyzed with the mock pipeline (no real model). */
async function seedCase(request: APIRequestContext): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: `E2E-SRC-${Date.now().toString(36)}`, species: 'canine', clinical_history: 'Synthetic sources E2E.' },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true },
  })
  expect(conf.ok(), await conf.text()).toBeTruthy()
  const caseId = (await conf.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()
  return caseId
}

test('report screen: the sources behind the AI draft sit above the editor', async ({ page, request }) => {
  const caseId = await seedCase(request)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)

  // The demo brain MR draft cites knowledge-base passages.
  const box = page.getByRole('region', { name: 'Kullanılan kaynaklar' })
  await expect(box).toBeVisible({ timeout: 30_000 })
  await expect(box).toContainText('klinik kanıt değildir')
  // The mock draft records which passages it used but no [S#] map, so titles carry the list.
  const first = box.locator('summary').first()
  await expect(first).toContainText('(örnek)')

  // One click shows the passage text, which is hidden before.
  const text = box.locator('details').first().locator('p')
  await expect(text).toBeHidden()
  await first.click()
  await expect(text).toBeVisible()
  await expect(text).not.toBeEmpty()

  // Above the report text, not below it.
  const boxTop = (await box.boundingBox())!.y
  // The editor's hint line is always there; "AI taslağına dön" shows only once the text differs from the draft.
  const editorTop = (await page.getByText(/Düzenlemek için yazıya tıklayın/).first().boundingBox())!.y
  expect(boxTop).toBeLessThan(editorTop)
})
