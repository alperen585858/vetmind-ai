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

  await page.getByRole('link', { name: 'Atamayı düzenle' }).click()
  await expect(page).toHaveURL(/radyologlarim/)
  await expect(page.getByText('Otomatik radyolog atama')).toBeInViewport()
})

test('a failed load is not shown as "nothing waits"', async ({ page }) => {
  let down = true
  await page.route(/\/cases\/counts/, (r) => (down ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json: COUNTS })))
  await loginAs(page, 'admin@demo.local')
  await expect(page.getByText('Bazı bilgiler yüklenemedi. Bu sayfa eksik ya da eski olabilir.')).toBeVisible()
  await expect(page.getByText('Şu an sizi bekleyen bir iş yok.')).toHaveCount(0)
  down = false
  await page.getByRole('button', { name: 'Yenile' }).click()
  await expect(page.getByText('2 raporun süresi geçti')).toBeVisible()
  await expect(page.getByText('Bazı bilgiler yüklenemedi. Bu sayfa eksik ya da eski olabilir.')).toHaveCount(0)
})

test('a refresh that fails keeps what was shown, and the clinics come back with the next one', async ({ page }) => {
  let down = false
  const clinic = { clinic_id: 'c1', name: 'Deneme Klinik', owner_name: null, state: 'active', cases_30d: 3, cases_prev_30d: 2, last_case_at: null, reports_30d: 0, avg_report_hours: null, on_time_rate: null }
  const answer = (json: unknown) => (r: import('@playwright/test').Route) => (down ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json }))
  await page.route(/\/cases\/counts/, answer(COUNTS))
  await page.route(/\/admin\/clinics\/activity/, answer([clinic]))
  await loginAs(page, 'admin@demo.local')
  await expect(page.getByText('Deneme Klinik')).toBeVisible()
  await expect(page.getByText('Sistem çalışıyor.')).toBeVisible()

  down = true
  await page.getByRole('button', { name: 'Yenile' }).click()
  await expect(page.getByText('Klinik listesi alınamadı.')).toBeVisible()
  await expect(page.getByText('Sistemde bir sorun var.')).toBeVisible()
  await expect(page.getByText('Deneme Klinik')).toBeVisible()
  await expect(page.getByText('2 raporun süresi geçti')).toBeVisible()

  down = false
  await page.getByRole('button', { name: 'Yenile' }).click()
  await expect(page.getByText('Klinik listesi alınamadı.')).toHaveCount(0)
  await expect(page.getByText('Sistem çalışıyor.')).toBeVisible()
})

test('the fee page jumps to the assignment rules once, not after every save', async ({ page }) => {
  await loginAs(page, 'admin@demo.local')
  await page.setViewportSize({ width: 1280, height: 500 })
  await page.goto('/radyologlarim?bolum=atama')
  const rules = page.getByText('Otomatik radyolog atama')
  await expect(rules).toBeInViewport()
  const fee = page.getByRole('spinbutton').first()
  await fee.fill('41')
  const loaded = page.waitForResponse((r) => /radiologist-payouts$/.test(r.url()) && r.request().method() === 'GET')
  await page.getByRole('button', { name: 'Ücreti kaydet' }).click()
  await loaded
  await page.waitForTimeout(500)
  await expect(fee).toBeInViewport()
})
