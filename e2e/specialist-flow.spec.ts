import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'

/** After an approval the next waiting case is offered; an earlier approved report opens in place. Synthetic data only. */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'
const SHOTS = process.env.E2E_SHOTS

async function waitingCase(request: APIRequestContext, name: string, patientId: string): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: name, species: 'canine', clinical_history: 'Synthetic specialist flow.' },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true, patient_id: patientId },
  })
  expect(conf.ok(), await conf.text()).toBeTruthy()
  const id = (await conf.json()).case_id as string
  expect((await request.post(`${API}/cases/${id}/analyze`)).ok()).toBeTruthy()
  return id
}

/** The synthetic slices carry no scale; give them half a millimetre per pixel (Pixel Spacing before Bits Allocated). */
function withScale(file: Buffer): Buffer {
  const at = file.indexOf(Buffer.from([0x28, 0x00, 0x00, 0x01, 0x55, 0x53]))
  if (at < 0) throw new Error('Bits Allocated not found in the synthetic file')
  const spacing = Buffer.concat([Buffer.from([0x28, 0x00, 0x30, 0x00, 0x44, 0x53, 8, 0]), Buffer.from('0.5\\0.5 ')])
  return Buffer.concat([file.subarray(0, at), spacing, file.subarray(at)])
}

test('approval leads to the next waiting case, where the earlier report can be read', async ({ page, request }) => {
  const name = `Akış-${Date.now().toString(36)}`
  const patient = await request.post(`${API}/patients`, { data: { name, species: 'canine' } })
  const patientId = (await patient.json()).patient_id as string
  const first = await waitingCase(request, name, patientId)
  const second = await waitingCase(request, name, patientId)
  for (const [id, priority] of [[first, 'normal'], [second, 'stat']]) {
    const res = await request.patch(`${API}/cases/${id}/assignment`, { data: { assigned_reviewer_id: 'expert@demo.local', priority } })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
  await loginAsExpert(page)
  await page.route(/\/cases\/[^/]+\/dicom\/files\/\d+/, async (route) => {
    const res = await route.fetch()
    const body = withScale(await res.body())
    await route.fulfill({ status: res.status(), contentType: 'application/dicom', body })
  })
  await page.goto(`/vakalar/${first}/calisma`)
  await page.getByRole('button', { name: /^Onayla$/i }).click()
  await page.getByRole('button', { name: /Onayı onayla/i }).click()
  const offer = page.getByRole('dialog', { name: 'Rapor onaylandı' })
  await expect(offer).toBeVisible({ timeout: 30_000 })
  await expect(offer.getByText(name)).toBeVisible()
  await expect(offer.getByRole('button', { name: 'Raporu aç' })).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/approved-next.png` })
  await offer.getByRole('button', { name: 'Sıradaki vakaya geç' }).click()
  await page.waitForURL(new RegExp(`/vakalar/${second}/calisma`))
  await expect(page.getByRole('button', { name: /^Onayla$/i })).toBeVisible({ timeout: 30_000 })

  // A distance on the calibrated synthetic slice becomes one line of the findings.
  await page.getByRole('button', { name: 'Mesafe (M)' }).click()
  const box = (await page.getByRole('application', { name: 'DICOM görüntüleyici' }).locator('canvas').first().boundingBox())!
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 5 })
  await page.mouse.up()
  const distance = page.getByRole('group', { name: 'Mesafe ölçümü' })
  // Scrolling on must not change the slice the line names.
  const slice = /kesit (\d+)/.exec((await distance.textContent()) ?? '')![1]
  await page.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await distance.getByLabel('Ne ölçüldü?').fill('Sentetik kitle')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/distance.png` })
  await distance.getByRole('button', { name: 'Rapora ekle' }).click()
  await expect(page.getByText(new RegExp(`- Sentetik kitle: \\d+\\.\\d mm \\(.*kesit ${slice}\\)\\.`)).first()).toBeVisible()

  const read = page.getByRole('button', { name: 'Raporu oku' })
  if (!(await read.isVisible())) await page.getByRole('tab', { name: /Geçmiş|Önceki|Hasta/i }).first().click()
  await read.click()
  await expect(page.getByText('Onaylı rapor, sürüm 1')).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/prior-report.png` })
  await expect(page).toHaveURL(new RegExp(`/vakalar/${second}/calisma`))
})
