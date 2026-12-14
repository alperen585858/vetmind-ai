import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

/** Issue #294 — Prev/Next must not leave the case when the draft could not be saved. */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

async function analyzedCase(request: APIRequestContext, tag: string): Promise<string> {
  const created = await request.post(`${API}/cases`, {
    data: {
      patient_name: `${tag}-${Date.now().toString(36)}`,
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      scenario: 'brain_mri_suspected',
      clinical_history: 'Synthetic save-before-leave E2E.',
    },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const caseId = (await created.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()
  // Both on the radiologist's own worklist, so Prev/Next has a neighbour.
  const assigned = await request.patch(`${API}/cases/${caseId}/assignment`, { data: { assigned_reviewer_id: 'expert@demo.local' } })
  expect(assigned.ok(), await assigned.text()).toBeTruthy()
  return caseId
}

test('a failed save keeps the radiologist on the case with their text; a good save moves on', async ({ page, request }) => {
  await analyzedCase(request, 'Leave-A')
  const caseId = await analyzedCase(request, 'Leave-B')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)

  const next = page.getByRole('button', { name: 'Sonraki', exact: true })
  const prev = page.getByRole('button', { name: 'Önceki', exact: true })
  // The worklist loads after the case; then one of the two neighbours is reachable.
  await expect.poll(async () => (await next.isEnabled()) || (await prev.isEnabled()), { timeout: 20_000 }).toBe(true)
  const move = (await next.isEnabled()) ? next : prev

  // Sections are click-to-edit; type a note and leave the box (Escape keeps the text).
  await page.locator('section div[role="button"]').first().click()
  const editor = page.locator('section textarea').first()
  await editor.fill(`${await editor.inputValue()}\nKaydedilmemiş uzman notu.`)
  await editor.press('Escape')
  const note = page.getByText('Kaydedilmemiş uzman notu.')
  await expect(note).toBeVisible()

  await page.route('**/report/draft', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 503, body: '{"detail":"down"}' }) : route.continue(),
  )
  await move.click()
  await expect(page.getByText('Taslak kaydedilemedi').first()).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/vakalar/${caseId}/calisma$`))
  await expect(note).toBeVisible()

  await page.unroute('**/report/draft')
  await move.click()
  await expect(page).not.toHaveURL(new RegExp(`/vakalar/${caseId}/calisma$`), { timeout: 15_000 })
  await expect(page).toHaveURL(/\/vakalar\/[^/]+\/calisma$/)
})
