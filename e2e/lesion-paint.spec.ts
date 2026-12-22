import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'
const SIZE = 64
const SLICES = 5

/** Synthetic MR series: 0.5 x 1 mm pixels, 2 mm between slices, a bright disc as the "lesion". */
async function seedMr(request: APIRequestContext): Promise<string> {
  const study = `1.2.826.0.512.${Date.now()}`
  const form = new FormData()
  for (let i = 0; i < SLICES; i++) {
    const samples = Array.from({ length: SIZE * SIZE }, (_, p) => {
      const [x, y] = [p % SIZE, Math.floor(p / SIZE)]
      return Math.hypot(x - 32, y - 32) < 10 ? 800 : 200 + ((x * 3 + y * 5 + i * 17) % 90)
    })
    const dcm = syntheticDicom({
      rows: SIZE,
      cols: SIZE,
      samples,
      studyInstanceUid: study,
      seriesInstanceUid: `${study}.1`,
      sopInstanceUid: `${study}.1.${i + 1}`,
      pixelSpacing: '0.5\\1.0',
      imageOrientationPatient: '1\\0\\0\\0\\1\\0',
      imagePositionPatient: `0\\0\\${i * 2}`,
    })
    form.append('files', new File([dcm.slice()], `IM${i + 1}.dcm`, { type: 'application/dicom' }))
  }
  form.append('patient_name', `E2E-VOXEL-${Date.now().toString(36)}`)
  form.append('species', 'canine')
  form.append('clinical_history', 'Synthetic painted-lesion E2E, not a real patient.')
  const up = await request.post(`${API}/dicom/upload`, { multipart: form })
  expect(up.ok(), await up.text()).toBeTruthy()
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: {
      accept_suggestion: false,
      modality: 'MR',
      anatomical_region: 'BRAIN',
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

const viewerOf = (page: Page) => page.getByRole('application', { name: 'DICOM görüntüleyici' })

/** Voxels drawn on the shown slice. */
const drawn = (viewer: Locator) =>
  viewer.getByTestId('lesion-layer').evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
    let n = 0
    for (let i = 3; i < data.length; i += 4) if (data[i]) n++
    return n
  })

async function drag(page: Page, layer: Locator, from: [number, number], to: [number, number]) {
  await layer.scrollIntoViewIfNeeded()
  const box = (await layer.boundingBox())!
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1])
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 })
  await page.mouse.up()
}

test('a lesion painted on two slices is saved with its volume, reopened, corrected and locked', async ({ page, request }) => {
  const caseId = await seedMr(request)
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  const viewer = viewerOf(page)
  const layer = viewer.getByTestId('lesion-layer')
  const list = page.getByTestId('lesions')
  await expect(layer).toBeVisible({ timeout: 30_000 })
  await expect(list).toContainText('3B lezyonlar (0)')

  await viewer.getByRole('button', { name: /^Lezyonu kesit kesit boya/ }).click()
  await drag(page, layer, [0.42, 0.5], [0.58, 0.5])
  const first = await drawn(viewer)
  expect(first).toBeGreaterThan(50)
  // Undo takes the stroke back; painting again gives the same voxels.
  await viewer.getByRole('button', { name: 'Geri al' }).click()
  await expect.poll(() => drawn(viewer)).toBe(0)
  await drag(page, layer, [0.42, 0.5], [0.58, 0.5])
  expect(await drawn(viewer)).toBe(first)

  await viewer.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await expect.poll(() => drawn(viewer)).toBe(0)
  await drag(page, layer, [0.42, 0.5], [0.58, 0.5])
  const second = await drawn(viewer)
  await viewer.getByLabel('Lezyon adı').fill('Sentetik kitle')
  if (process.env.LESION_SHOT) await page.screenshot({ path: `${process.env.LESION_SHOT}-boyarken.png` })
  await viewer.getByTestId('lesion-bar').getByRole('button', { name: 'Lezyonu kaydet' }).click()
  await expect(list).toContainText('3B lezyonlar (1)')

  // Known geometry: 0.5 x 1 x 2 mm, so one voxel is 1 mm³ and the count is the volume.
  const read = async () => (await (await request.get(`${API}/cases/${caseId}/lesion-masks`)).json())[0]
  const kept = await read()
  expect([kept.voxel_count, kept.slices.length]).toEqual([first + second, 2])
  expect(kept.volume_mm3).toBeCloseTo(first + second, 3)
  await expect(list.getByTestId('lesion')).toContainText('Sentetik kitle')
  await expect(list.getByTestId('lesion')).toContainText(/(mm³|cm³)/)

  await page.reload()
  await expect(list).toContainText('3B lezyonlar (1)', { timeout: 30_000 })
  await list.getByRole('button', { name: 'Kesitte göster' }).click()
  await expect.poll(() => drawn(viewer)).toBe(first)
  if (process.env.LESION_SHOT) await page.screenshot({ path: `${process.env.LESION_SHOT}-kayitli.png` })

  // Correct it: erase part of the first slice.
  await list.getByRole('button', { name: 'Lezyonu düzelt' }).click()
  await viewer.getByTestId('lesion-bar').getByRole('button', { name: 'Sil', exact: true }).click()
  await drag(page, layer, [0.42, 0.5], [0.46, 0.5])
  await expect.poll(() => drawn(viewer)).toBeLessThan(first)
  await viewer.getByTestId('lesion-bar').getByRole('button', { name: 'Lezyonu kaydet' }).click()
  await expect.poll(async () => (await read()).revision).toBe(2)
  expect((await read()).voxel_count).toBeLessThan(first + second)

  const approve = await request.post(`${API}/cases/${caseId}/review`, { data: { reviewer_id: 'expert-demo', action: 'approve' } })
  expect(approve.ok(), await approve.text()).toBeTruthy()
  const late = await request.delete(`${API}/cases/${caseId}/lesion-masks/${kept.mask_id}`)
  expect(late.status()).toBe(409)
})

test('a radiograph has no 3D brush', async ({ page, request }) => {
  const up = await request.post(`${API}/dicom/demo/thorax_xr`, {
    multipart: { patient_name: `E2E-XR-${Date.now().toString(36)}`, species: 'canine', clinical_history: 'Synthetic.' },
  })
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true },
  })
  const caseId = (await conf.json()).case_id as string
  expect((await request.post(`${API}/cases/${caseId}/analyze`)).ok()).toBeTruthy()
  await loginAsExpert(page)
  await openExpertReviewForCase(page, caseId)
  await expect(viewerOf(page).getByRole('button', { name: /^Mesafe/ })).toBeVisible({ timeout: 30_000 })
  await expect(viewerOf(page).getByRole('button', { name: /^Lezyonu kesit kesit boya/ })).toHaveCount(0)
  await expect(page.getByTestId('lesions')).toHaveCount(0)
})
