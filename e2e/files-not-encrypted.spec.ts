import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/** Protected mode may run without file encryption; the administrator has to see that. */
for (const [mode, shown] of [['none', true], ['aes-256-gcm', false]] as const) {
  test(`system status, protected mode, encryption "${mode}": ${shown ? 'warns' : 'is quiet'}`, async ({ page }) => {
    await page.route('**/api/v1/health', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...(await response.json()), deployment_mode: 'protected', encryption_at_rest: mode },
      })
    })
    await loginAs(page, 'admin@demo.local')
    await page.goto('/sistem')
    await expect(page.getByText('deployment_mode')).toBeVisible()
    await expect(page.getByTestId('files-not-encrypted')).toHaveCount(shown ? 1 : 0)
  })
}
