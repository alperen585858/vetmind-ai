import { expect, test } from '@playwright/test'
import { loginAs, switchRole } from './helpers/auth'

/** The design trial belongs to one demo person; everybody else keeps today's screens. */
test('Dr. Tasarım sees the new design, also as the specialist', async ({ page }) => {
  await loginAs(page, 'tasarim@demo.local')
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await expect(page.getByText('Dr. Tasarım').first()).toBeVisible()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')

  await switchRole(page, /Uzman/i)
  await expect(page.getByText('Prof. Dr. Ahmet Demir').first()).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/kuyruk')
  await expect(page.getByRole('heading', { name: 'Radyolog İş Listesi' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
})

test('the vet who signs in after Dr. Tasarım keeps the current design', async ({ page }) => {
  await loginAs(page, 'tasarim@demo.local')
  await expect(page.locator('html')).toHaveAttribute('data-design', 'new')
  await page.getByRole('button', { name: 'Çıkış yap' }).click()
  await loginAs(page, 'vet@demo.local')
  await expect(page.getByText('Dr. Tasarım')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveAttribute('data-design')
})
