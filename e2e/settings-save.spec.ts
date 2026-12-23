import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/** The answer to a save used to replace what the person had changed in the meantime. */
test('a change made while a save is running stays and can be saved', async ({ page }) => {
  await loginAs(page, 'vet@demo.local')
  await page.goto('/ayarlar')
  const alerts = page.getByRole('switch', { name: /Mesaj uyarıları/ })
  const email = page.getByRole('switch', { name: /E-posta bildirimleri/ })
  const save = page.getByRole('button', { name: 'Kaydet', exact: true })
  await expect(alerts).toBeVisible()
  const alertsBefore = await alerts.getAttribute('aria-checked')
  const emailBefore = await email.getAttribute('aria-checked')

  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/settings/me', async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  await alerts.click()
  const sent = page.waitForRequest((r) => r.url().includes('/settings/me') && r.method() !== 'GET')
  await save.click()
  await sent
  await email.click()
  answer()

  await expect(page.getByText('Ayarlar kaydedildi').first()).toBeVisible()
  await expect(email).not.toHaveAttribute('aria-checked', emailBefore!)
  await expect(alerts).not.toHaveAttribute('aria-checked', alertsBefore!)
  await expect(save).toBeEnabled()

  // The second save sends the later change, and the page has nothing left to save.
  await page.unroute('**/settings/me')
  await save.click()
  await expect(save).toBeDisabled()
  await page.reload()
  await expect(email).not.toHaveAttribute('aria-checked', emailBefore!)

  // Back to how the other tests expect it.
  await alerts.click()
  await email.click()
  await save.click()
  await expect(save).toBeDisabled()
})
