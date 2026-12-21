import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/** A warning on the clinic's care tiles leads to the cases behind it. Synthetic answers only. */
test('a care warning leads the clinic owner to the cases behind it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  // One unread critical result, fixed so the test does not depend on what other tests left.
  await page.route('**/api/v1/clinic/insights', async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    body.care = {
      critical_30d: 1,
      critical_open: 1,
      critical_ack_median_minutes: null,
      follow_ups_open: 0,
      follow_ups_overdue: 0,
      follow_ups_due_90d: 0,
      follow_ups_done_90d: 0,
      follow_ups_dismissed_90d: 0,
    }
    await route.fulfill({ response: res, json: body })
  })
  await page.route('**/api/v1/care/overview', (route) =>
    route.fulfill({
      json: {
        critical: [
          {
            case_id: 'case-e2e-care-link',
            patient_name: 'Sentetik Bakım',
            species: 'canine',
            modality: 'MR',
            anatomical_region: 'BRAIN',
            note: 'Sentetik kritik not.',
            flagged_by: 'expert@demo.local',
            flagged_at: new Date().toISOString(),
          },
        ],
        follow_ups: [],
      },
    }),
  )
  await loginAs(page, 'clinic-owner@demo.local')

  const board = page.locator('#care-board')
  await expect(board).toContainText('Sentetik Bakım')
  // Reading the tiles, the list is out of sight; the warning brings it into view.
  const show = page.getByRole('button', { name: 'Vakaları göster' })
  await page.getByRole('heading', { name: 'Takip kalitesi' }).scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollBy(0, 200))
  await expect(board).not.toBeInViewport()
  await show.click()
  await expect(board).toBeInViewport()
})
