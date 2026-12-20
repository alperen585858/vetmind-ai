import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

// The referring vet corrects a sent case until the specialist decides; species is fixed once
// the analysis ran, and the change is recorded on the case.
test('vet corrects the name and history of a sent case', async ({ page, request }) => {
  const name = `Duz-${Date.now().toString(36)}`
  const response = await request.post(`${API}/cases`, {
    data: { patient_name: name, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Eski öykü', scenario: 'brain_mri_suspected' },
  })
  await expect(response).toBeOK()
  const { case_id } = await response.json()
  await expect(await request.post(`${API}/cases/${case_id}/analyze`)).toBeOK()

  await loginAsVet(page)
  await page.goto(`/vakalar/${case_id}`)
  await page.getByRole('button', { name: 'Bilgileri düzelt' }).click({ timeout: 20_000 })
  const form = page.getByRole('form', { name: 'Hasta bilgilerini ve öyküyü düzelt' })
  await expect(form.getByText('Analiz bu türe göre yapıldı; değiştirilemez.')).toBeVisible()
  const save = form.getByRole('button', { name: 'Kaydet' })
  await expect(save).toBeDisabled()
  await form.getByLabel('Hasta adı *').fill(`${name}-yeni`)
  await form.getByLabel('Klinik geçmiş').fill('Düzeltilmiş öykü')
  await save.click()
  await expect(page.getByText('Bilgiler düzeltildi')).toBeVisible()
  await expect(form).toHaveCount(0)

  const record = await (await request.get(`${API}/cases/${case_id}`)).json()
  expect(record.patient_name).toBe(`${name}-yeni`)
  expect(record.clinical_history).toBe('Düzeltilmiş öykü')
  expect(record.species).toBe('canine')
  const logged = record.activity.filter((e: { kind: string }) => e.kind === 'patient_info_updated')
  expect(logged).toHaveLength(1)
  expect(logged[0].detail).toBe('patient_name, clinical_history')
})
