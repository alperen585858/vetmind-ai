import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

// English texts are loaded on demand (src/i18n; the entry-bundle size is checked by
// npm run check:bundle). Switching must show English, and a returning English user must
// start in English after a reload.
test('switching to English loads the English texts and survives a reload', async ({ page }) => {
  await page.goto('/giris')
  await expect(page.getByRole('heading', { name: 'Giriş yap', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'EN', exact: true })).toHaveAttribute('aria-pressed', 'true')

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'TR', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Giriş yap', exact: true })).toBeVisible()
})

// #299: the address is localized on a language change; the open form must keep what was typed.
test('switching language keeps the New Case form', async ({ page }) => {
  await loginAsVet(page)
  await page.goto('/vakalar/yeni')
  const name = `Dil-${Date.now().toString(36)}`
  await page.getByLabel(/Hasta adı/i).fill(name)

  await page.getByRole('button', { name: 'EN', exact: true }).click()
  await expect(page).toHaveURL(/\/cases\/new$/)
  await expect(page.getByLabel(/Patient name/i)).toHaveValue(name)

  await page.getByRole('button', { name: 'TR', exact: true }).click()
  await expect(page).toHaveURL(/\/vakalar\/yeni$/)
  await expect(page.getByLabel(/Hasta adı/i)).toHaveValue(name)
})
