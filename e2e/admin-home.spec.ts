import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const COUNTS = { all: 9, in_progress: 5, overdue: 2, approved: 3, failed: 1, cancelled: 0, by_status: { created: 2, awaiting_review: 3, approved: 3, failed: 1 }, experts: [] }

/** The admin's home says what needs the admin, and every button leads somewhere the admin may go. */
test('the admin home lists what waits and leads to the place to act', async ({ page }) => {
  await page.route(/\/cases\/counts/, (r) => r.fulfill({ json: COUNTS }))
  await loginAs(page, 'admin@demo.local')
  await expect(page.getByRole('heading', { name: 'Sizi bekleyenler' })).toBeVisible()
  await expect(page.getByText('2 raporun süresi geçti')).toBeVisible()
  await expect(page.getByText('1 vakanın analizi yapılamadı')).toBeVisible()
  // The admin may not open cases, so none is offered as a link.
  await expect(page.locator('main a[href*="/vakalar"]')).toHaveCount(0)

  await page.getByRole('button', { name: 'Atamayı düzenle' }).click()
  await expect(page).toHaveURL(/radyologlarim/)
  await expect(page.getByText('Otomatik radyolog atama')).toBeInViewport()
})

test('a failed load is not shown as "nothing waits"', async ({ page }) => {
  let down = true
  await page.route(/\/cases\/counts/, (r) => (down ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json: COUNTS })))
  await loginAs(page, 'admin@demo.local')
  await expect(page.getByText('Bazı bilgiler yüklenemedi. Bu sayfa eksik olabilir.')).toBeVisible()
  await expect(page.getByText('Şu an sizi bekleyen bir iş yok.')).toHaveCount(0)
  down = false
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByText('2 raporun süresi geçti')).toBeVisible()
  await expect(page.getByText('Bazı bilgiler yüklenemedi. Bu sayfa eksik olabilir.')).toHaveCount(0)
})
