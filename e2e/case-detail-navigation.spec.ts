import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

test('legacy messages link opens the clinical summary and imaging remains accessible', async ({ page, request }) => {
  const response = await request.post(`${API}/cases`, {
    data: {
      patient_name: 'Navigation demo',
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      clinical_history: 'Synthetic navigation fixture',
      scenario: 'brain_mri_suspected',
      owner_name: 'Demo Owner',
      owner_email: 'navigation@example.com',
      owner_email_consent: false,
    },
  })
  await expect(response).toBeOK()
  const { case_id } = await response.json()

  await loginAsVet(page)
  await page.goto(`/vakalar/${case_id}?tab=mesajlar&ref=list`)
  await expect(page.getByRole('tab', { name: 'Özet' })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(`/vakalar/${case_id}?tab=genel&ref=list`)

  const banner = page.getByRole('region', { name: 'Hasta temel bilgileri' })
  await expect(banner.getByRole('heading', { name: 'Navigation demo' })).toBeVisible()
  await expect(banner.getByRole('button', { name: 'DICOM görüntüle' })).toHaveCount(0)
  await expect(banner.getByRole('button', { name: 'Mesajlar' })).toHaveCount(0)

  const overview = page.getByRole('tabpanel', { name: 'Özet' })
  await expect(overview.getByRole('button', { name: 'Mesajlar', exact: true })).toHaveCount(0)
  // Four plain tabs; AI findings and sources live in Report, history in Documents and history.
  await expect(page.getByText('Diğer vaka modülleri')).toHaveCount(0)
  await expect(page.getByRole('tab')).toHaveText(['Özet', 'Görüntüler', 'Rapor', 'Belgeler ve geçmiş'])
  // #69: no separate progress box on the overview.
  await expect(overview.getByText('Vaka ilerleme')).toHaveCount(0)

  await page.getByRole('tab', { name: 'Belgeler ve geçmiş' }).click()
  await expect(page).toHaveURL(`/vakalar/${case_id}?tab=belgeler&ref=list`)
  const timeline = page.getByTestId('case-timeline')
  await expect(timeline.getByText('Vaka oluşturuldu')).toBeVisible()
  await expect(page.getByText('Görüntülendi', { exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Rapor' }).click()
  await expect(page).toHaveURL(`/vakalar/${case_id}?tab=rapor&ref=list`)
  await page.goBack()
  await expect(page.getByRole('tab', { name: 'Belgeler ve geçmiş' })).toHaveAttribute('aria-selected', 'true')

  // Old addresses still open the tab that now holds their content.
  await page.goto(`/vakalar/${case_id}?tab=gecmis&ref=list`)
  await expect(page).toHaveURL(`/vakalar/${case_id}?tab=belgeler&ref=list`)

  await page.getByRole('tab', { name: 'Görüntüler' }).click()
  const imaging = page.getByRole('tabpanel', { name: 'Görüntüler' })
  await expect(imaging).toBeVisible()
  // #74: the case viewer shows only the case's own study; no sample or local-file paths.
  await expect(imaging.getByTestId('case-study-source')).toHaveText('DICOM yok')
  for (const name of ['Örnek', 'Örnek yükle', 'Vakadan yükle', 'Dosya', 'Dosya seç', 'Klasör']) {
    await expect(imaging.getByRole('button', { name, exact: true })).toHaveCount(0)
  }
  await expect(imaging.locator('input[type="file"]')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Görüntüler' })).toHaveAttribute('aria-selected', 'true')
})

test('a late report offers the vet the question box on the same page', async ({ page, request }) => {
  const response = await request.post(`${API}/cases`, {
    data: {
      patient_name: 'Geciken demo',
      species: 'canine',
      modality: 'MR',
      anatomical_region: 'BRAIN',
      clinical_history: 'Synthetic late-report fixture',
      scenario: 'brain_mri_suspected',
    },
  })
  await expect(response).toBeOK()
  const { case_id } = await response.json()
  expect((await request.post(`${API}/cases/${case_id}/analyze`)).ok()).toBeTruthy()
  // The promised time has passed: the answer says so, nothing else about the case changes.
  await page.route(new RegExp(`/api/v1/cases/${case_id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json()
    body.review_due_at = new Date(Date.now() - 6 * 3600_000).toISOString()
    await route.fulfill({ response: res, json: body })
  })
  await page.setViewportSize({ width: 1280, height: 600 })
  await loginAsVet(page)
  await page.goto(`/vakalar/${case_id}`)

  const ask = page.getByRole('button', { name: 'Uzmana sorun' })
  await expect(ask).toBeVisible({ timeout: 30_000 })
  const box = page.locator('#case-ask')
  await expect(box).not.toBeInViewport()
  await ask.click()
  await expect(box).toBeInViewport()
})
