import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert, loginAsVet } from './helpers/auth'
import { acknowledgeApprovalWarnings } from './helpers/workflow'

/** After an approval the next waiting case is offered; an earlier approved report opens in place. Synthetic data only. */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'
const SHOTS = process.env.E2E_SHOTS

async function waitingCase(
  request: APIRequestContext,
  name: string,
  patientId: string,
  history?: Record<string, string>,
): Promise<string> {
  const up = await request.post(`${API}/dicom/demo/brain_mri`, {
    multipart: { patient_name: name, species: 'canine', clinical_history: 'Synthetic specialist flow.' },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const conf = await request.post(`${API}/dicom/ingestions/${(await up.json()).ingest_id}/confirm`, {
    data: { accept_suggestion: true, imaging_source_permission_verified: true, imaging_analysis_consent_verified: true, patient_id: patientId, ...(history ? { clinical_history_structured: history } : {}) },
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
  // The report is still the AI draft word for word: the dialog says so and asks for a tick first.
  const confirmApprove = page.getByRole('button', { name: /Onayı onayla/i })
  await expect(page.getByText(/AI taslağıyla kelimesi kelimesine aynı/)).toBeVisible()
  await expect(confirmApprove).toBeDisabled()
  await page.getByRole('checkbox', { name: /Gördüm, raporu yine de onaylıyorum/ }).check()
  await acknowledgeApprovalWarnings(page)
  await confirmApprove.click()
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

test('the approval dialog shows the clinic\'s question and a side that does not match', async ({ page, request }) => {
  const name = `Soru-${Date.now().toString(36)}`
  const patient = await request.post(`${API}/patients`, { data: { name, species: 'canine' } })
  const id = await waitingCase(request, name, (await patient.json()).patient_id as string, {
    radiologist_questions: 'Kitle cerrahiye uygun mu?',
  })
  const saved = await request.put(`${API}/cases/${id}/report/draft`, {
    data: { editor_id: 'expert@demo.local', findings: 'Sağ frontal lobda 12 mm kitle.', impression: 'Sol frontal lobda 12 mm kitle.', recommendations: '4 hafta sonra kontrol MR önerilir.' },
  })
  expect(saved.ok(), await saved.text()).toBeTruthy()

  await loginAsExpert(page)
  await page.goto(`/vakalar/${id}/calisma`)
  await page.getByRole('button', { name: /^Onayla$/i }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Kitle cerrahiye uygun mu?')).toBeVisible()
  await expect(dialog.getByText('Sonuçta sol yazıyor, bulgularda yalnızca sağ geçiyor.')).toBeVisible()
  if (SHOTS) {
    await page.waitForTimeout(600) // the dialog has faded in
    await page.screenshot({ path: `${SHOTS}/final-look.png` })
  }
  // The report names a repeat study; one press turns it into the clinic's reminder.
  const reminder = dialog.getByRole('button', { name: 'Hatırlat: 4 hafta sonra' })
  await reminder.scrollIntoViewIfNeeded()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/recheck.png` })
  await reminder.click()
  await expect(dialog.getByRole('combobox')).toHaveValue('4')
  await expect(reminder).toHaveCount(0)
  // The contradiction cannot be skipped: approval waits until the specialist ticks it.
  const confirm = dialog.getByRole('button', { name: /Onayı onayla/i })
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /Sonuçta sol yazıyor[\s\S]*bu haliyle onaylıyorum/ }).check()
  await acknowledgeApprovalWarnings(page)
  await expect(confirm).toBeEnabled()
})

test('the clinic writes down how the case ended', async ({ page, request }) => {
  const name = `Sonuç-${Date.now().toString(36)}`
  const patient = await request.post(`${API}/patients`, { data: { name, species: 'canine' } })
  const id = await waitingCase(request, name, (await patient.json()).patient_id as string)
  const approved = await request.post(`${API}/cases/${id}/review`, { data: { reviewer_id: 'expert@demo.local', action: 'approve' } })
  expect(approved.ok(), await approved.text()).toBeTruthy()

  await loginAsVet(page)
  await page.goto(`/vakalar/${id}`)
  await page.getByRole('button', { name: 'Sonucu yaz' }).click()
  const save = page.getByRole('button', { name: 'Kaydet', exact: true })
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: 'Ameliyat', exact: true }).click()
  await page.getByRole('button', { name: 'Kısmen uyumlu', exact: true }).click()
  await page.getByLabel('Ne bulundu?').fill('T12-T13 disk materyali çıkarıldı.')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/outcome-form.png` })
  await save.click()
  await expect(page.getByRole('heading', { name: 'Vakanın sonucu' })).toBeVisible()
  await expect(page.getByText('T12-T13 disk materyali çıkarıldı.')).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/outcome.png` })
})
