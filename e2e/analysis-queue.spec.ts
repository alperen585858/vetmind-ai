import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

test('an analysis that waits for its turn shows its place in line and can be stopped', async ({ page }) => {
  await loginAs(page, 'vet@demo.local')
  const created = await page.request.post('/api/v1/cases', {
    data: {
      patient_name: 'Sıra Deneme',
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      clinical_history: 'Synthetic queue test.',
      scenario: 'brain_mri_suspected',
    },
  })
  expect(created.status(), await created.text()).toBe(201)
  const caseId = ((await created.json()) as { case_id: string }).case_id
  // The e2e models answer at once, so a full machine is played by the job answers.
  const job = { job_id: 'job-waiting', case_id: caseId, status: 'queued', progress_pct: 0, analysis_mode: 'mock' }
  await page.route(`**/api/v1/cases/${caseId}`, async (route) => {
    const response = await route.fetch()
    const json = { ...(await response.json()), status: 'analyzing', latest_job_id: job.job_id }
    await route.fulfill({ response, json })
  })
  await page.route(`**/api/v1/jobs/${job.job_id}`, (route) => route.fulfill({ json: job }))
  await page.route(`**/api/v1/jobs/${job.job_id}/time-left`, (route) =>
    route.fulfill({ json: { state: 'queued', low_s: null, high_s: null, ahead: 2 } }),
  )

  await page.goto(`/vakalar/${caseId}/isleme`)
  await expect(page.getByRole('heading', { name: 'Analiz sırada bekliyor' })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Önünüzde bekleyen analiz sayısı: 2')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Analizi durdur' })).toBeEnabled()
  if (process.env.QUEUE_SHOT) await page.screenshot({ path: process.env.QUEUE_SHOT })
})
