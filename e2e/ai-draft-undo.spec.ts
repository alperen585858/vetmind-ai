import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** Synthetic brain MR case, analysed with the mock pipeline, whose draft the specialist has already edited. */
async function editedCase(request: APIRequestContext, marker: string): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: `E2E-UNDO-${Date.now().toString(36)}`, species: 'canine', clinical_history: 'Synthetic undo E2E.' },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true },
  })
  expect(conf.ok(), await conf.text()).toBeTruthy()
  const caseId = (await conf.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()
  const saved = await request.put(`${API}/cases/${caseId}/report/draft`, {
    data: {
      editor_id: 'expert@demo.local',
      technique: 'Sentetik teknik.',
      findings: `${marker} uzmanın kendi bulgu metni.`,
      impression: 'Sentetik değerlendirme.',
      recommendations: 'Sentetik öneri.',
    },
  })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  return caseId
}

test('"back to AI draft" can be undone for 20 seconds, then the offer goes', async ({ page, request }) => {
  const marker = `Elle-${Date.now().toString(36)}`
  const caseId = await editedCase(request, marker)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)

  const own = page.getByText(marker).first()
  const backToAi = page.getByRole('button', { name: 'AI taslağına dön' })
  const undo = page.getByRole('button', { name: 'AI taslağından önceki metne geri dön' })
  await expect(own).toBeVisible({ timeout: 30_000 })

  // Replaced by the AI draft; one click brings back exactly the specialist's text.
  await backToAi.click()
  await expect(own).toBeHidden()
  await expect(undo).toBeVisible()
  await undo.click()
  await expect(own).toBeVisible()
  await expect(undo).toBeHidden()

  // Unused, the offer goes after 20 seconds and the AI draft stays.
  await page.clock.install()
  await backToAi.click()
  await expect(undo).toBeVisible()
  await page.clock.fastForward(21_000)
  await expect(undo).toBeHidden()
  await expect(own).toBeHidden()
})
