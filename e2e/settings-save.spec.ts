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

/** The page loads again when the language changes; that must not undo either choice. */
test('after a failed save, a language picked in the top bar and the unsaved change both stay', async ({ page }) => {
  await loginAs(page, 'vet@demo.local')
  await page.goto('/ayarlar')
  const switches = page.getByRole('switch')
  await expect(switches.first()).toBeVisible()
  // One good save, so that the server holds Turkish as this person's language.
  await switches.last().click()
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled()
  const before = await switches.first().getAttribute('aria-checked')

  await switches.first().click()
  await page.route('**/settings/me', (route) =>
    route.request().method() === 'GET' ? route.continue() : route.fulfill({ status: 503, json: { detail: 'down' } }))
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await expect(page.getByText('Kaydedilemedi').first()).toBeVisible()
  await page.unroute('**/settings/me')

  await page.getByRole('banner').getByRole('button', { name: 'EN', exact: true }).click()
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeEnabled()
  await expect(switches.first()).not.toHaveAttribute('aria-checked', before!)
  await expect(page.locator('main select').filter({ hasText: 'English' })).toHaveValue('en')

  const sent = page.waitForRequest((r) => r.url().includes('/settings/me') && r.method() !== 'GET')
  await save.click()
  expect((await sent).postDataJSON().language).toBe('en')
  await expect(save).toBeDisabled()
  await expect(switches.first()).not.toHaveAttribute('aria-checked', before!)

  // Back to how the other tests expect it.
  await page.getByRole('banner').getByRole('button', { name: 'TR', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeVisible()
  await switches.last().click()
  await switches.first().click()
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled()
})

test('a language picked in the top bar while a save is running stays', async ({ page }) => {
  await loginAs(page, 'vet@demo.local')
  await page.goto('/ayarlar')
  const first = page.getByRole('switch').first()
  await expect(first).toBeVisible()
  const before = await first.getAttribute('aria-checked')
  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/settings/me', async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  await first.click()
  const sent = page.waitForRequest((r) => r.url().includes('/settings/me') && r.method() !== 'GET')
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click()
  await sent
  await page.getByRole('banner').getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  answer()

  await expect(page.getByText('Ayarlar kaydedildi').first()).toBeVisible()
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeEnabled()
  await expect(page.locator('main select').filter({ hasText: 'English' })).toHaveValue('en')
  await expect(first).not.toHaveAttribute('aria-checked', before!)

  // The next save stores the new language; then back to how the other tests expect it.
  await page.unroute('**/settings/me')
  await first.click()
  await save.click()
  await expect(save).toBeDisabled()
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  await page.getByRole('banner').getByRole('button', { name: 'TR', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Ayarlar', level: 1 })).toBeVisible()
})
