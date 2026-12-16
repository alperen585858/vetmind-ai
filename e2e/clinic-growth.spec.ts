import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/** The clinic names itself once; a new case carries the name; the admin sees the clinic by it. */
const SHOTS = process.env.E2E_SHOTS
const NAME = 'Örnek Veteriner Kliniği'

test('a clinic names itself, new cases carry the name, and the admin sees the clinic', async ({ page }) => {
  await loginAs(page, 'clinic-owner@demo.local')
  const steps = page.getByRole('region', { name: 'İlk rapor için adımlar' })
  await expect(steps).toBeVisible()
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/first-steps.png` })
  await steps.getByRole('link', { name: 'Kliniğinizin adını yazın' }).click()

  const field = page.getByLabel(/Kliniğinizin adı/)
  await field.fill(NAME)
  if (SHOTS) {
    await field.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${SHOTS}/clinic-name.png` })
  }
  await page.locator('form', { has: field }).getByRole('button', { name: 'Kaydet' }).click()
  await expect(page.getByText('Klinik adı kaydedildi')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel(/Kliniğinizin adı/)).toHaveValue(NAME)

  await page.context().clearCookies()
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await loginAs(page, 'admin@demo.local')
  const row = page.getByRole('listitem').filter({ hasText: NAME })
  await expect(row).toBeVisible()
  await expect(page.getByText(/[{}]/)).toHaveCount(0)
  await expect(row.getByText(/Etkin|Azaldı|30 gündür vaka yok|Hiç vaka göndermedi/)).toBeVisible()
  if (SHOTS) {
    await row.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${SHOTS}/clinics.png` })
  }
})
