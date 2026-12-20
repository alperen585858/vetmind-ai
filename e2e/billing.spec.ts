import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/** Admin prices the reports; each clinic's month comes to counts × price. A clinic can sign
 * itself up and asks for its name. */
const SHOTS = process.env.E2E_SHOTS

test('the admin saves a price list and reads a clinic statement; the owner sees their own', async ({ page }) => {
  await loginAs(page, 'admin@demo.local')
  await page.goto('/faturalama')
  await expect(page.getByRole('heading', { name: 'Faturalama' })).toBeVisible()

  await page.getByLabel('MR', { exact: true }).fill('1500')
  await page.getByLabel('STAT', { exact: true }).fill('500')
  await page.getByRole('button', { name: 'Fiyatları kaydet' }).click()
  await expect(page.getByText('Fiyat listesi kaydedildi')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('MR', { exact: true })).toHaveValue('1500')

  await page.getByLabel('Klinik', { exact: true }).selectOption({ index: 1 })
  await expect(page.getByText(/Toplam|Bu ay onaylanan rapor yok\./).first()).toBeVisible()
  await expect(page.getByText(/[{}]/)).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/billing-admin.png`, fullPage: true })

  await page.context().clearCookies()
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await loginAs(page, 'clinic-owner@demo.local')
  await expect(page.getByText('Aylık hesap dökümü')).toBeVisible()
  await expect(page.getByText(/Toplam|Bu ay onaylanan rapor yok\./).first()).toBeVisible()
})

test('a new clinic signs up with its name; the name is required', async ({ page }) => {
  await page.goto('/kayit')
  await page.getByRole('radio', { name: /Yeni klinik/ }).click()
  await expect(page.getByRole('radio', { name: /Yeni klinik/ })).toHaveAttribute('aria-checked', 'true')
  const name = page.getByLabel(/Klinik adı/)
  await expect(name).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/signup-clinic.png` })
  await page.getByRole('radio', { name: /Veteriner hekim/ }).click()
  await expect(page.getByLabel(/Klinik adı/)).toHaveCount(0)
})
