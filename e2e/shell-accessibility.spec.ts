import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

test('the mobile drawer receives focus, traps Tab and returns focus on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await loginAsVet(page)
  const trigger = page.getByRole('button', { name: 'Menüyü aç' })
  const drawer = page.locator('#main-sidebar')
  await expect(drawer).toBeHidden()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.focus()
  await page.keyboard.press('Enter')
  const close = drawer.getByRole('button', { name: 'Menüyü kapat' })
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  const logout = drawer.getByRole('button', { name: 'Çıkış yap' })
  await expect(logout).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(drawer.getByRole('link').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(drawer).toBeHidden()

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(drawer.getByRole('link').first()).toBeVisible()
  await expect(trigger).toBeHidden()
})

test('resizing an open drawer to desktop clears its mobile-only state', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await loginAsVet(page)
  const trigger = page.getByRole('button', { name: 'Menüyü aç' })
  await trigger.click()
  await expect(page.getByRole('dialog', { name: 'Ana menü' })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('dialog', { name: 'Ana menü' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Ana menü' })).toBeVisible()
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#main-sidebar')).toBeHidden()
})

test('the notification panel fits small viewports with content and both bulk actions', async ({ page }) => {
  await page.route('**/api/v1/notifications', (route) => route.fulfill({ json: {
    items: [{
      notification_id: 'notice-1', kind: 'message', title: 'Tetkik güncellendi',
      body: 'Görüntüler incelemeye hazır.', link_path: '/', read_at: null,
      created_at: '2026-12-01T09:00:00Z',
    }],
    unread_count: 1,
  } }))
  await loginAsVet(page)
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 720 })
    const bell = page.getByRole('button', { name: /bildirim/i })
    await bell.click()
    const panel = page.getByRole('region', { name: 'Bildirimler' })
    await expect(panel.getByText('Tetkik güncellendi')).toBeVisible()
    const elements = [
      panel,
      panel.getByText('Bildirimler', { exact: true }),
      panel.getByRole('button', { name: 'Tümünü okundu işaretle' }),
      panel.getByRole('button', { name: 'Tümünü sil' }),
      panel.getByRole('button', { name: /Tetkik güncellendi/ }),
    ]
    for (const element of elements) {
      const box = await element.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  }
})
