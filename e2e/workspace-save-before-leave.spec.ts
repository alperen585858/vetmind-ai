import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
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

/** Sections are click-to-edit; type a note and leave the box (Escape keeps the text). */
async function typeNote(page: Page, note: string) {
  await page.locator('section div[role="button"]').first().click()
  const editor = page.locator('section textarea').first()
  await editor.fill(`${await editor.inputValue()}\n${note}`)
  await editor.press('Escape')
  await expect(page.getByText(note).first()).toBeVisible()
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

  await typeNote(page, 'Kaydedilmemiş uzman notu.')
  const note = page.getByText('Kaydedilmemiş uzman notu.')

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

test('text typed during an outage is saved by itself when the network is back', async ({ page, request }) => {
  const caseId = await analyzedCase(request, 'Outage-Retry')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  await page.route('**/report/draft', (route) => (route.request().method() === 'PUT' ? route.abort('failed') : route.continue()))
  await typeNote(page, 'Kesintide yazılan not.')
  await expect(page.getByText(/Otomatik kayıt yapılamadı/).first()).toBeVisible()

  await page.unroute('**/report/draft')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(/^Kaydedildi/).first()).toBeVisible()
  await expect.poll(async () => await (await request.get(`${API}/cases/${caseId}`)).text()).toContain('Kesintide yazılan not.')
})

test('text that could not be saved is back when the case is opened again, after the case says it could not load', async ({ page, request }) => {
  const caseId = await analyzedCase(request, 'Outage-Leave')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  await page.route('**/report/draft', (route) => (route.request().method() === 'PUT' ? route.abort('failed') : route.continue()))
  await typeNote(page, 'Ayrılırken kaydedilemeyen not.')
  await page.getByRole('link', { name: 'İş listesine dön' }).first().click({ timeout: 10_000 })
  await expect(page).toHaveURL(/\/kuyruk/)
  await expect(page.getByText('Son değişiklikleriniz kaydedilemedi')).toBeVisible()

  const record = new RegExp(`/api/v1/cases/${caseId}$`)
  await page.route(record, (route) => route.abort('failed'))
  await page.goBack()
  await expect(page.getByText('Vaka yüklenemedi')).toBeVisible()
  await expect(page.getByText(/ulaşılamıyor/).first()).toBeVisible()
  await expect(page.getByText('Vaka bulunamadı')).toHaveCount(0)

  await page.unroute(record)
  await page.unroute('**/report/draft')
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByText('Ayrılırken kaydedilemeyen not.').first()).toBeVisible()
  await expect.poll(async () => await (await request.get(`${API}/cases/${caseId}`)).text()).toContain('Ayrılırken kaydedilemeyen not.')
})

test('a server that never answers is named after a minute instead of loading for ever', async ({ page, request }) => {
  const caseId = await analyzedCase(request, 'Silent')
  await loginAsExpert(page)
  await page.clock.install()
  const record = new RegExp(`/api/v1/cases/${caseId}$`)
  await page.route(record, () => undefined) // taken, never answered
  const asked = page.waitForRequest(record)
  await page.goto(`/vakalar/${caseId}/calisma`)
  await asked
  await page.clock.runFor(50_000)
  await expect(page.getByText('Vaka yüklenemedi')).toHaveCount(0)
  await page.clock.runFor(15_000)
  await expect(page.getByText('Vaka yüklenemedi')).toBeVisible()
  await expect(page.getByText(/zamanında yanıt vermedi/).first()).toBeVisible()

  await page.unroute(record)
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.locator('section div[role="button"]').first()).toBeVisible()
})

test('a case that does not exist still says not found', async ({ page }) => {
  await loginAsExpert(page)
  await page.goto('/vakalar/case-doesnotexist/calisma')
  await expect(page.getByText('Vaka bulunamadı')).toBeVisible()
  await expect(page.getByText('Vaka yüklenemedi')).toHaveCount(0)
})

test('text typed after a save whose answer was lost is back too', async ({ page, request }) => {
  const caseId = await analyzedCase(request, 'Outage-Lost-Answer')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  let arrived = 0
  await page.route('**/report/draft', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    // The first save reaches the server, its answer does not reach the browser; then nothing does.
    if (arrived++ === 0) await route.fetch()
    return route.abort('failed')
  })
  await typeNote(page, 'Birinci not.')
  await expect(page.getByText(/Otomatik kayıt yapılamadı/).first()).toBeVisible()
  await typeNote(page, 'İkinci not.')
  await page.getByRole('link', { name: 'İş listesine dön' }).first().click({ timeout: 10_000 })
  await expect(page.getByText('Son değişiklikleriniz kaydedilemedi')).toBeVisible()
  await page.unroute('**/report/draft')
  await page.goBack()
  await expect(page.getByText('İkinci not.').first()).toBeVisible()
  await expect.poll(async () => await (await request.get(`${API}/cases/${caseId}`)).text()).toContain('İkinci not.')
})

test('a reject that did not go through does not lose the text', async ({ page, request }) => {
  const caseId = await analyzedCase(request, 'Outage-Reject')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  await page.route(/\/report\/draft$|\/review$/, (route) => (route.request().method() === 'GET' ? route.continue() : route.abort('failed')))
  await typeNote(page, 'Reddederken yazılan not.')
  await expect(page.getByText(/Otomatik kayıt yapılamadı/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Diğer işlemler' }).click()
  await page.getByRole('button', { name: /^Reddet$/i }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Yanlış bulgu' }).click()
  await dialog.locator('textarea').last().fill('Kesinti sırasında red denemesi.')
  await dialog.getByRole('button', { name: /^Reddet$/i }).click()
  await expect(page.getByText(/ulaşılamıyor/).first()).toBeVisible()
  await page.keyboard.press('Escape')
  // Leaving tries to save, which this text no longer does by itself: it must still be kept.
  await page.getByRole('link', { name: 'İş listesine dön' }).first().click({ timeout: 10_000 })
  await expect(page).toHaveURL(/\/kuyruk/)
  await page.unroute(/\/report\/draft$|\/review$/)
  await page.goBack()
  await expect(page.getByText('Reddederken yazılan not.').first()).toBeVisible()
})
