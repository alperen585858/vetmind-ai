import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

/** The menu count and the PACS page share one list; a failed refresh keeps the last one. */
const study = (id: string, name: string) => ({
  ingest_id: id, patient_name: name, species: 'canine', modality: 'MR', series_count: 1, instance_count: 3,
  received_parts: 1, created_at: '2026-12-07T09:00:00Z', blocked: false,
})

test('menu shows how many studies wait, and an outage does not empty the list', async ({ page }) => {
  let down = false
  await page.route('**/api/v1/pacs/inbox', (route) =>
    down
      ? route.fulfill({ status: 503, body: '{"detail":"unavailable"}', contentType: 'application/json' })
      : route.fulfill({ json: [study('i1', 'Sentetik Bir'), study('i2', 'Sentetik İki')] }),
  )
  await loginAsVet(page)
  const link = page.getByRole('link', { name: /Gelen Tetkikler/ })
  await expect(link).toContainText('2')

  await link.click()
  await expect(page.getByText('Sentetik Bir')).toBeVisible()
  down = true
  const failed = page.waitForResponse((r) => r.url().endsWith('/pacs/inbox') && r.status() === 503)
  await page.getByRole('button', { name: 'Yenile' }).click()
  await failed
  await expect(page.getByRole('status').filter({ hasText: 'Son başarılı sorgunun sonucu gösteriliyor' })).toBeVisible()
  await expect(page.getByText('Sentetik İki')).toBeVisible()
  await expect(link).toContainText('2')
})
