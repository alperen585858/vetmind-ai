import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

async function conflictingCase(request: APIRequestContext) {
  const res = await request.post(`${API}/cases`, {
    data: { patient_name: `Models-${Date.now().toString(36)}`, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Sentetik', scenario: 'conflicting' },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  const id = (await res.json()).case_id as string
  const an = await request.post(`${API}/cases/${id}/analyze`)
  expect(an.ok(), await an.text()).toBeTruthy()
  return id
}

test('radiologist sees each model on its own, marked as demo, with the conflict first', async ({ page, request }) => {
  const id = await conflictingCase(request)
  await loginAsExpert(page)
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()

  const models = page.getByRole('list', { name: 'Modeller' })
  await expect(models.locator('[data-run-outcome="findings"]')).toHaveCount(2)
  await expect(models.getByText('DEMO (mock)')).toHaveCount(2)
  await expect(models.getByText('Gerçek model')).toHaveCount(0)
  await expect(page.getByText(/Demo çıktı/)).toBeVisible()
  await expect(models.getByText(/^Süre:/)).toHaveCount(2)

  const row = page.locator('[data-row-kind]').first()
  await expect(row).toHaveAttribute('data-row-kind', 'conflict')
  await expect(row.getByText('mock-brain-mri-v1', { exact: true })).toBeVisible()
  await expect(row.getByText('mock-brain-mri-alt-v1', { exact: true })).toBeVisible()
  await expect(row.getByText(/farklı bulgu türleri/)).toBeVisible()
})

test('expert edits leave the model records as they were; a vet cannot read them', async ({ request }) => {
  const id = await conflictingCase(request)
  const read = async () => (await request.get(`${API}/cases/${id}/model-runs`)).json()
  const before = await read()
  const findings = await (await request.get(`${API}/cases/${id}/findings`)).json()
  const evidence = findings.findings.flatMap((f: { evidence_references: { evidence_id: string }[] }) => f.evidence_references)[0].evidence_id
  const reject = await request.post(`${API}/cases/${id}/evidence/${evidence}/review`, { data: { action: 'reject' } })
  expect(reject.ok(), await reject.text()).toBeTruthy()
  expect(await read()).toEqual(before)
  const asVet = await request.get(`${API}/cases/${id}/model-runs`, { headers: { 'X-VetMind-Demo-Role': 'vet' } })
  expect(asVet.status()).toBe(403)
})
