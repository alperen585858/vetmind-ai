import { expect, test, type Page } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'

/**
 * #368 — the radiologist worklist is paged, sorted and counted on the server. A queue of
 * 5 000 cases: the page asks for one page and the tab counters, tabs and search go to the
 * server, "load more" asks for the next page, and a failed request shows an error with a
 * retry instead of an empty queue.
 */
const TOTAL = 5_000
const PAGE = 50
/** The worklist's empty-state title for the "all" tab (review.emptyNoMatch). */
const EMPTY_TITLE = 'Eşleşen vaka yok'

function row(i: number, name: string) {
  return {
    case_id: `case-wl${String(i).padStart(5, '0')}`,
    patient_name: name,
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status: 'awaiting_review',
    priority: 'normal',
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    review_due_at: new Date(Date.now() + 40 * 3_600_000).toISOString(),
  }
}

type Seen = { list: URL[]; counts: URL[]; failing: boolean; countsFailing: boolean }

async function mockServer(page: Page): Promise<Seen> {
  const seen: Seen = { list: [], counts: [], failing: false, countsFailing: false }
  await page.route(/\/api\/v1\/cases\/worklist\/counts/, (route) => {
    seen.counts.push(new URL(route.request().url()))
    if (seen.countsFailing) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'down' }) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ all: TOTAL, urgent: 321, sla: 45, mine: 6, by_modality: { MR: 4000, CT: 1000 }, by_region: { BRAIN: TOTAL } }),
    })
  })
  await page.route(/\/api\/v1\/cases\/worklist\?/, async (route) => {
    const url = new URL(route.request().url())
    seen.list.push(url)
    if (seen.failing) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'down' }) })
    }
    const headers = { 'content-type': 'application/json', 'access-control-expose-headers': 'X-Total-Count' }
    const q = url.searchParams.get('q')
    if (q) {
      const hit = q === 'zeytin-son' ? [row(TOTAL, 'Zeytin-Son')] : []
      return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(hit.length) }, body: JSON.stringify(hit) })
    }
    const limit = Number(url.searchParams.get('limit') || 500)
    const offset = Number(url.searchParams.get('offset') || 0)
    const rows = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, k) => row(offset + k + 1, `Kuyruk ${offset + k + 1}`))
    return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(TOTAL) }, body: JSON.stringify(rows) })
  })
  return seen
}

test('one page and server counters, tabs, more and search go to the server', async ({ page }) => {
  const seen = await mockServer(page)
  await loginAsExpert(page)
  await page.goto('/kuyruk')
  await expect(page.getByText('Kuyruk 1', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  // One page only (dev StrictMode may send the same first request twice, the first aborted).
  expect(new Set(seen.list.map(String)).size).toBe(1)
  const first = seen.list[0]
  expect(first.searchParams.get('limit')).toBe(String(PAGE))
  expect(first.searchParams.get('status')).toBe('awaiting_review')
  expect(first.searchParams.get('sort')).toBe('worklist')
  await expect(page.getByRole('tab', { name: /Acil/ })).toContainText('321')
  await expect(page.getByRole('tab', { name: /Toplam vaka/ })).toContainText(String(TOTAL))

  await page.getByRole('button', { name: `${PAGE} vaka daha yükle` }).click()
  await expect(page.getByText('Kuyruk 100', { exact: true }).first()).toBeVisible()
  expect(seen.list.at(-1)?.searchParams.get('offset')).toBe(String(PAGE))

  await page.getByRole('tab', { name: /Acil/ }).click()
  await expect.poll(() => seen.list.at(-1)?.searchParams.getAll('priority')).toEqual(['stat', 'urgent'])

  await page.getByRole('searchbox').first().fill('Zeytin-Son')
  await expect(page.getByText('Zeytin-Son').first()).toBeVisible({ timeout: 15_000 })
  expect(seen.list.at(-1)?.searchParams.get('q')).toBe('zeytin-son')
  expect(seen.counts.at(-1)?.searchParams.get('q')).toBe('zeytin-son')
})

test('a failed worklist request shows the error and a retry, not an empty queue', async ({ page }) => {
  const seen = await mockServer(page)
  seen.failing = true
  await loginAsExpert(page)
  await page.goto('/kuyruk')
  await expect(page.getByText(/İş listesi alınamadı/).first()).toBeVisible({ timeout: 30_000 })
  // No "nothing to review" message under the error: the queue is unknown, not empty.
  await expect(page.getByText(EMPTY_TITLE)).toHaveCount(0)
  seen.failing = false
  await page.getByRole('button', { name: 'Yeniden dene' }).first().click()
  await expect(page.getByText('Kuyruk 1', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
})

test('failed tab counters say so and keep the list', async ({ page }) => {
  const seen = await mockServer(page)
  seen.countsFailing = true
  await loginAsExpert(page)
  await page.goto('/kuyruk')
  await expect(page.getByText('Kuyruk 1', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Sekme sayıları alınamadı/)).toBeVisible()
  seen.countsFailing = false
  await page.getByRole('button', { name: 'Yeniden dene' }).first().click()
  await expect(page.getByRole('tab', { name: /Acil/ })).toContainText('321')
  await expect(page.getByText(/Sekme sayıları alınamadı/)).toHaveCount(0)
})
