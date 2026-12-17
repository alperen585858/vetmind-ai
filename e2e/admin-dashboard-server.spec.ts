import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/**
 * #368 — the admin dashboard counts every visible case on the server, not the browser's copy
 * of the case list (which stops at 5 000). The browser's copy is served empty here: the
 * numbers and the latest cases must still come from the server.
 */
const TOTAL = 12_345

test('admin dashboard: totals, status chart and latest cases come from the server', async ({ page }) => {
  const recentAsked: URL[] = []
  await page.route(/\/api\/v1\/cases\/counts(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        all: TOTAL,
        in_progress: 345,
        overdue: 0,
        approved: 12_000,
        failed: 0,
        cancelled: 0,
        by_status: { approved: 12_000, awaiting_review: 300, revision_requested: 45 },
        experts: [],
      }),
    }),
  )
  await page.route(/\/api\/v1\/cases\?/, (route) => {
    const url = new URL(route.request().url())
    const headers = { 'content-type': 'application/json', 'access-control-expose-headers': 'X-Total-Count' }
    if (url.searchParams.get('limit') === '6') {
      recentAsked.push(url)
      const row = {
        case_id: 'CASE-SERVER-1',
        patient_name: 'Sunucudan-Gelen',
        species: 'canine',
        modality: 'MR',
        anatomical_region: 'BRAIN',
        status: 'approved',
        created_at: new Date().toISOString(),
      }
      return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(TOTAL) }, body: JSON.stringify([row]) })
    }
    // The browser's own copy of the list: empty, as if it had stopped long before.
    return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': '0' }, body: '[]' })
  })

  await loginAs(page, 'admin@demo.local')
  await page.goto('/')

  await expect(page.getByLabel(`Vakalar: ${TOTAL}`)).toBeVisible()
  await expect(page.getByText('Sunucudan-Gelen')).toBeVisible()
  expect(recentAsked.at(-1)?.searchParams.get('sort')).toBe('created_desc')
  // Status chart legend from the server's per-status counts; revision requests count as in review.
  await expect(page.locator('li', { hasText: 'Onaylı' }).filter({ hasText: '12000' })).toBeVisible()
  await expect(page.locator('li', { hasText: 'İncelemede' }).filter({ hasText: '345' })).toBeVisible()
})

test("team member's recent cases are asked from the server for that person", async ({ page }) => {
  const asked: URL[] = []
  await page.route(/\/api\/v1\/cases\?/, (route) => {
    const url = new URL(route.request().url())
    const headers = { 'content-type': 'application/json', 'access-control-expose-headers': 'X-Total-Count' }
    if (url.searchParams.get('limit') === '5') {
      asked.push(url)
      const row = {
        case_id: 'CASE-STAFF-1',
        patient_name: 'Kisiye-Ozel',
        species: 'feline',
        modality: 'XR',
        anatomical_region: 'THORAX',
        status: 'awaiting_review',
        created_at: new Date().toISOString(),
      }
      return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': '1' }, body: JSON.stringify([row]) })
    }
    // The browser's own copy of the list knows nothing about this person.
    return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': '0' }, body: '[]' })
  })

  await loginAs(page, 'clinic-owner@demo.local')
  await page.goto('/ayarlar')
  // CardHeader: h3 > div > div > header div > card
  const card = page.getByRole('heading', { name: 'Ekip yönetimi' }).locator('xpath=../../../..')
  await card.getByRole('listitem').first().getByRole('button').first().click()

  await expect(page.getByRole('dialog').getByText('Kisiye-Ozel')).toBeVisible()
  const url = asked.at(-1)!
  const person = url.searchParams.get('assigned_to') ?? url.searchParams.get('submitted_by')
  expect(person).toMatch(/@/)
  expect(url.searchParams.get('sort')).toBe('created_desc')
})
