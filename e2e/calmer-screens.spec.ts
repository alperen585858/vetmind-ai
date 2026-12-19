import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { loginAsExpert, loginAsVet } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** Synthetic brain MR case, analyzed with the mock pipeline (no real model). */
async function seedCase(request: APIRequestContext): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: `E2E-CALM-${Date.now().toString(36)}`, species: 'canine', clinical_history: 'Synthetic layout E2E.' },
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

const viewerOf = (page: Page) => page.getByRole('application', { name: 'DICOM görüntüleyici' })

/** Drags over the same two image points, whatever size the image has on screen. */
async function measure(page: Page, canvas: Locator) {
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  return box.width
}

test('reading room: the image fills its place and a measurement is the same at every size', async ({ page, request }) => {
  const caseId = await seedCase(request)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  const viewer = viewerOf(page)
  const canvas = viewer.locator('canvas').first()
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('navigation')).toHaveCount(0)
  // Polled: the menu slides away first.
  const stageShare = async () => {
    const stage = (await viewer.getByTestId('viewer-stage').boundingBox())!
    return (stage.width * stage.height) / (1440 * 900)
  }
  await expect.poll(stageShare).toBeGreaterThanOrEqual(0.5)
  await viewer.getByRole('button', { name: /^Mesafe/ }).click()

  const wide = await measure(page, canvas)
  expect(wide).toBeGreaterThan(600)
  const marks = page.getByTestId('viewer-mark')
  await expect(marks).toHaveCount(1)

  await page.setViewportSize({ width: 1280, height: 640 })
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(wide - 100)
  await measure(page, canvas)
  await expect(marks).toHaveCount(2)
  const values = (await marks.allTextContents()).map((text) => Number(/(\d+(?:\.\d+)?) (?:mm|px)/.exec(text)?.[1]))
  expect(values[0]).toBeGreaterThan(0)
  // One screen pixel is less than one image pixel here, so rounding the pointer costs under one unit.
  expect(Math.abs(values[0]! - values[1]!)).toBeLessThanOrEqual(1)

  // Leaving the room brings the menu back.
  await page.getByRole('link', { name: 'İş listesine dön' }).click()
  await expect(page.getByRole('navigation').first()).toBeVisible()
})

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`finished case: image and conclusion are on the first screen at ${size.width} px`, async ({ page, request }) => {
    const caseId = await seedCase(request)
    const approved = await request.post(`${API}/cases/${caseId}/review`, {
      headers: { 'X-VetMind-Demo-Role': 'admin' },
      data: { reviewer_id: 'expert-demo', action: 'approve' },
    })
    expect(approved.ok(), await approved.text()).toBeTruthy()
    const conclusion = ((await approved.json()).draft_report.impression.text as string).slice(0, 25)
    await page.setViewportSize(size)
    await loginAsVet(page)
    await page.goto(`/vakalar/${caseId}`)
    await expect(viewerOf(page).locator('canvas').first()).toBeInViewport({ ratio: 0.95, timeout: 30_000 })
    await expect(page.getByRole('heading', { name: 'Sonuç', exact: true })).toBeInViewport()
    const text = page.getByText(conclusion).first()
    const top = (await text.boundingBox())!.y
    const bar = size.width < 640 ? (await page.getByRole('button', { name: 'Sahip için özet', exact: true }).boundingBox())!.y : size.height
    expect(top + 24).toBeLessThan(bar)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)

    // Opening the report is not sharing it.
    await page.goto(`/raporlar/${caseId}`)
    await expect(page.getByRole('button', { name: 'Sahibiyle paylaşıldı' })).toBeVisible({ timeout: 25_000 })
    await expect.poll(async () => (await (await request.get(`${API}/cases/${caseId}`)).json()).report_viewed_at).toBeTruthy()
    expect((await (await request.get(`${API}/cases/${caseId}`)).json()).report_delivered_at).toBeNull()
  })
}
