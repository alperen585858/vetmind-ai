import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

/**
 * #368 — the vet dashboard is counted on the server (GET /cases/overview), not from the
 * browser's copy of the case list (which stops at 5 000). That copy is served empty here.
 */
const row = (id: string, name: string, status: string) => ({
  case_id: id,
  patient_name: name,
  species: 'canine',
  modality: 'MR',
  anatomical_region: 'BRAIN',
  status,
  created_at: new Date().toISOString(),
})

const OVERVIEW = {
  pipeline: { preparing: 3, review: 4, ready: 7_001, shared: 12_345 },
  species: { dog: 9, cat: 2, other: 1 },
  todo_counts: { failed: 0, messages: 1, report: 7_000, draft: 0 },
  todo_total: 7_001,
  todos: [{ kind: 'messages', case: row('CASE-MSG-1', 'Mesajli-Hasta', 'awaiting_review') }],
  on_the_way: [row('CASE-WAY-1', 'Yoldaki-Hasta', 'awaiting_review')],
  weeks: [{ start: '2026-12-14', count: 5 }],
  recent: [row('CASE-NEW-1', 'Sunucudan-Yeni', 'approved')],
}

async function emptyStoreCopy(page: import('@playwright/test').Page) {
  await page.route(/\/api\/v1\/cases\?/, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-expose-headers': 'X-Total-Count', 'x-total-count': '0' },
      body: '[]',
    }),
  )
}

test('vet dashboard: pipeline, to-dos and latest cases come from the server', async ({ page }) => {
  await emptyStoreCopy(page)
  await page.route(/\/api\/v1\/cases\/overview(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OVERVIEW) }),
  )

  await loginAs(page, 'vet@demo.local')
  await page.goto('/')

  await expect(page.locator('#vet-overview-title + ol li', { hasText: 'Paylaşıldı' })).toContainText('12345')
  await expect(page.getByRole('heading', { name: /Sizi bekleyenler/ })).toContainText('7001')
  await expect(page.getByText('Mesajli-Hasta')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Oku: Mesajli-Hasta' })).toBeVisible()
  await expect(page.getByText('Yoldaki-Hasta')).toBeVisible()
  await expect(page.getByText('Sunucudan-Yeni')).toBeVisible()
})

test('vet dashboard: a failed load says so and retries', async ({ page }) => {
  await emptyStoreCopy(page)
  let fail = true
  await page.route(/\/api\/v1\/cases\/overview(\?|$)/, (route) =>
    fail
      ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"down"}' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OVERVIEW) }),
  )

  await loginAs(page, 'vet@demo.local')
  await page.goto('/')

  const alert = page.getByRole('alert').filter({ hasText: 'Panel yüklenemedi' })
  await expect(alert).toBeVisible()
  // Not loaded is a dash, never a false zero.
  await expect(page.locator('#vet-overview-title + ol li', { hasText: 'Paylaşıldı' })).toContainText('—')
  fail = false
  await alert.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(alert).toBeHidden()
  await expect(page.locator('#vet-overview-title + ol li', { hasText: 'Paylaşıldı' })).toContainText('12345')
})

test('signing in does not load every case into the browser (#368)', async ({ page }) => {
  // The browser keeps only the cases it opens; lists and dashboards ask the server.
  const listReads: string[] = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname.endsWith('/api/v1/cases') && req.method() === 'GET') listReads.push(url.search)
  })
  await loginAs(page, 'vet@demo.local')
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /Sizi bekleyenler/ })).toBeVisible()
  await page.goto('/vakalar')
  await expect(page.getByRole('heading', { name: 'Vakalar', level: 1 })).toBeVisible()
  await page.waitForLoadState('networkidle')
  // Only the case list's own page (50 rows) is asked, never the old 250-row store fill.
  expect(listReads.filter((q) => q.includes('limit=250'))).toEqual([])
  expect(listReads.length).toBeGreaterThan(0)
})
