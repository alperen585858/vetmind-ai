import { expect, test, type Page } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

/**
 * #343 — the case list is filtered, counted and exported on the server. A clinic with
 * 10 000 cases: the list asks for one page, the cards show the server's counts, filters
 * and search go to the server, "load more" asks for the next page, a failed request shows
 * an error with a retry, and the CSV comes from the server.
 */
const TOTAL = 10_000
const PAGE = 50

function row(i: number, name: string, status = 'approved') {
  return {
    case_id: `CASE-${String(i).padStart(5, '0')}`,
    patient_name: name,
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status,
    created_at: new Date(Date.UTC(2026, 0, 1) + (TOTAL - i) * 60_000).toISOString(),
  }
}

type Seen = { list: URL[]; failing: boolean }

async function mockServer(page: Page): Promise<Seen> {
  const seen: Seen = { list: [], failing: false }
  await page.route(/\/api\/v1\/cases\/counts/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ all: TOTAL, in_progress: 12, overdue: 0, approved: 9000, failed: 3, cancelled: 0, by_status: {}, experts: [] }),
    }),
  )
  await page.route(/\/api\/v1\/cases\/export\.csv/, (route) =>
    route.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: '﻿Vaka no;Hasta\r\nCASE-00001;Hasta 1\r\n' }),
  )
  await page.route(/\/api\/v1\/cases\?/, async (route) => {
    const url = new URL(route.request().url())
    const limit = Number(url.searchParams.get('limit') || 250)
    if (limit === PAGE) {
      seen.list.push(url)
      if (seen.failing) {
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'down' }) })
      }
    }
    const headers = { 'content-type': 'application/json', 'access-control-expose-headers': 'X-Total-Count' }
    const q = url.searchParams.get('q')
    if (q) {
      const hit = q.toLocaleLowerCase('tr') === 'zeytin-son' ? [row(TOTAL, 'Zeytin-Son')] : []
      return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(hit.length) }, body: JSON.stringify(hit) })
    }
    const offset = Number(url.searchParams.get('offset') || 0)
    const rows = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, k) => row(offset + k + 1, `Hasta ${offset + k + 1}`))
    return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(TOTAL) }, body: JSON.stringify(rows) })
  })
  return seen
}

test('one page, server counts, filters, more and search over every case', async ({ page }) => {
  const seen = await mockServer(page)
  await loginAsVet(page)
  await page.goto('/vakalar')
  await expect(page.getByText('Hasta 1', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(`${PAGE} / ${TOTAL} vaka gösteriliyor`)).toBeVisible()
  // One page only (dev StrictMode may send the same first request twice, the first aborted).
  expect(new Set(seen.list.map(String)).size).toBe(1)
  expect(seen.list[0].searchParams.getAll('exclude_status')).toEqual(['cancelled'])
  await expect(page.getByRole('tab', { name: /Onaylı raporlar/ })).toContainText('9000')

  await page.getByRole('button', { name: `${PAGE} vaka daha yükle` }).click()
  await expect(page.getByText('Hasta 100', { exact: true }).first()).toBeVisible()
  expect(seen.list.at(-1)?.searchParams.get('offset')).toBe(String(PAGE))

  await page.getByRole('tab', { name: /Onaylı raporlar/ }).click()
  await expect.poll(() => seen.list.at(-1)?.searchParams.getAll('status')).toEqual(['approved'])

  await page.getByRole('searchbox').first().fill('Zeytin-Son')
  await expect(page.getByText('Zeytin-Son').first()).toBeVisible({ timeout: 15_000 })
  expect(seen.list.at(-1)?.searchParams.get('q')).toBe('Zeytin-Son')
})

test('a failed list request shows the error and a retry, not an empty list', async ({ page }) => {
  const seen = await mockServer(page)
  seen.failing = true
  await loginAsVet(page)
  await page.goto('/vakalar')
  await expect(page.getByText('Senkronizasyon başarısız').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('Hasta 1', { exact: true })).toHaveCount(0)
  seen.failing = false
  await page.getByRole('button', { name: 'Yeniden dene' }).first().click()
  await expect(page.getByText('Hasta 1', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
})

test('the CSV is downloaded from the server with the filters', async ({ page }) => {
  await mockServer(page)
  await loginAsVet(page)
  await page.goto('/vakalar')
  await expect(page.getByText('Hasta 1', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  const asked = page.waitForRequest(/\/api\/v1\/cases\/export\.csv/)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'CSV indir' }).click()
  const url = new URL((await asked).url())
  expect(url.searchParams.getAll('exclude_status')).toEqual(['cancelled'])
  expect(url.searchParams.get('lang')).toBe('tr')
  expect((await download).suggestedFilename()).toMatch(/^vetmind-vakalar-\d{4}-\d{2}-\d{2}\.csv$/)
})
