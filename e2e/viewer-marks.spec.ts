import { expect, test, type APIRequestContext } from '@playwright/test'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

/** Synthetic case (a thorax radiograph unless told otherwise), analyzed with the mock pipeline (no real model). */
async function seedCase(request: APIRequestContext, kind = 'thorax_xr', patientId?: string): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/${kind}`, {
    multipart: {
      patient_name: `E2E-MARKS-${Date.now().toString(36)}`,
      species: 'canine',
      clinical_history: 'Synthetic kept-measurement E2E — not a real patient.',
    },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  return confirmAndAnalyze(request, (await up.json()).ingest_id as string, { accept_suggestion: true, ...(patientId ? { patient_id: patientId } : {}) })
}

async function confirmAndAnalyze(request: APIRequestContext, ingestId: string, choice: Record<string, unknown>): Promise<string> {
  const conf = await request.post(`${API}/dicom/ingestions/${ingestId}/confirm`, {
    data: {
      ...choice,
      imaging_source_permission_verified: true,
      imaging_analysis_consent_verified: true,
    },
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

test('the viewer opens where the reader left it, and a key image stays and goes into the report (#411)', async ({ page, request }) => {
  const caseId = await seedCase(request, 'brain_mri')
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  const viewer = page.getByRole('application', { name: 'DICOM görüntüleyici' })
  const slice = viewer.getByText(/Kesit\s*\d+\s*\/\s*\d+/).first()
  await expect(slice).toContainText(/Kesit\s*1\s*\//, { timeout: 30_000 })

  await viewer.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await expect(slice).toContainText(/Kesit\s*2\s*\//)
  // Drag with the window tool: the window is no longer the automatic one.
  const canvas = viewer.locator('canvas').first()
  const pixels = () => canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())
  const automatic = await pixels()
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.4 + 60, box.y + box.height * 0.5 + 20, { steps: 4 })
  await page.mouse.up()
  const saved = () => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('vetmind.viewer.'))?.[1] ?? '')
  const before = await saved()
  expect(JSON.parse(before).ww).toBeGreaterThan(0)
  await expect.poll(pixels).not.toBe(automatic)
  const picture = await pixels()

  const keys = page.getByTestId('key-images')
  await keys.getByRole('button', { name: 'Bu kesiti işaretle' }).click()
  await expect(keys).toContainText('Anahtar görüntüler (1)')

  await page.reload()
  await expect(slice).toContainText(/Kesit\s*2\s*\//, { timeout: 30_000 })
  await expect.poll(pixels).toBe(picture)
  expect(await saved()).toBe(before)

  await expect(keys).toContainText('Anahtar görüntüler (1)')
  await keys.getByRole('button', { name: 'Rapora ekle' }).click()
  await expect(keys.getByTestId('key-image')).toContainText('Raporda')
  const specs = (await (await request.get(`${API}/cases/${caseId}`)).json()).draft_report.figure_specs
  expect(specs.map((s: { kind: string; items: unknown[] }) => [s.kind, s.items.length])).toEqual([['panel', 1]])
})

test('a case left in its second series opens in that series again (#411)', async ({ page, request }) => {
  // Two synthetic series of two slices; every slice has its own pattern, so the picture names the slice.
  const study = `1.2.826.0.411.${Date.now()}`
  const form = new FormData()
  for (const series of [1, 2]) {
    for (const slice of [1, 2]) {
      const samples = Array.from({ length: 64 * 64 }, (_, i) => ((i % 64) * series * 7 + Math.floor(i / 64) * slice * 11) % 1000)
      const uid = `${study}.${series}`
      const dcm = syntheticDicom({ rows: 64, cols: 64, samples, studyInstanceUid: study, seriesInstanceUid: uid, sopInstanceUid: `${uid}.${slice}` })
      form.append('files', new File([dcm.slice()], `IM${series}${slice}.dcm`, { type: 'application/dicom' }))
    }
  }
  form.append('patient_name', `E2E-SERIES-${Date.now().toString(36)}`)
  form.append('species', 'canine')
  form.append('clinical_history', 'Synthetic two-series E2E.')
  const up = await request.post(`${API}/dicom/upload`, { multipart: form })
  expect(up.ok(), await up.text()).toBeTruthy()
  const caseId = await confirmAndAnalyze(request, (await up.json()).ingest_id as string, {
    accept_suggestion: false,
    modality: 'MR',
    anatomical_region: 'BRAIN',
  })

  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  const viewer = page.getByRole('application', { name: 'DICOM görüntüleyici' })
  const slice = viewer.getByText(/Kesit\s*\d+\s*\/\s*\d+/).first()
  const pixels = () => viewer.locator('canvas').first().evaluate((c: HTMLCanvasElement) => c.toDataURL())
  await expect(slice).toContainText(/Kesit\s*1\s*\/\s*2/, { timeout: 30_000 })
  const strip = viewer.getByRole('button', { name: /\(2\)$/ })
  await expect(strip).toHaveCount(2)
  await viewer.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await expect(slice).toContainText(/Kesit\s*2\s*\//)
  const firstSeries = await pixels()

  await strip.nth(1).click()
  await expect(slice).toContainText(/Kesit\s*1\s*\//)
  await viewer.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await expect(slice).toContainText(/Kesit\s*2\s*\//)
  await expect.poll(pixels).not.toBe(firstSeries)
  const secondSeries = await pixels()

  await page.reload()
  await expect(slice).toContainText(/Kesit\s*2\s*\//, { timeout: 30_000 })
  await expect.poll(pixels).toBe(secondSeries)
})

test('the comparison shows the earlier study\'s kept measurements without a way to change them (#411)', async ({ page, request }) => {
  const patient = await request.post(`${API}/patients`, { data: { name: `Marks-${Date.now().toString(36)}`, species: 'canine' } })
  expect(patient.ok(), await patient.text()).toBeTruthy()
  const patientId = (await patient.json()).patient_id as string
  const older = await seedCase(request, 'brain_mri', patientId)
  const sop = (await (await request.get(`${API}/cases/${older}`)).json()).dicom_study.series[0].instances[0].sop_instance_uid
  const kept = await request.post(`${API}/cases/${older}/marks`, {
    data: { kind: 'distance', sop_instance_uid: sop, points: [{ x: 5, y: 5 }, { x: 30, y: 5 }], value: 12.5, unit: 'mm', label: '12.5 mm' },
  })
  expect(kept.ok(), await kept.text()).toBeTruthy()
  const approve = await request.post(`${API}/cases/${older}/review`, { data: { reviewer_id: 'expert-demo', action: 'approve' } })
  expect(approve.ok(), await approve.text()).toBeTruthy()
  const newer = await seedCase(request, 'brain_mri', patientId)

  await loginAsExpert(page)
  await page.goto(`/vakalar/${newer}`)
  await page.getByRole('button', { name: 'Karşılaştır', exact: true }).click({ timeout: 30_000 })
  const compare = page.getByRole('region', { name: 'Yan yana karşılaştırma' })
  await expect(compare.getByText(/Kayıtlı ölçüm ve anahtar görüntü: 1\./)).toBeVisible({ timeout: 30_000 })
  await expect(compare.locator('[data-testid="saved-marks"] [data-mark-kind="distance"]')).toHaveCount(1)
  await expect(compare.getByRole('button', { name: 'Ölçümü sil' })).toHaveCount(0)
})
