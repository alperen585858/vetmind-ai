import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

/** Issue #306 — a case older than the 5,000 loaded rows is still found by search. */
const TOTAL = 5001

function row(i: number, name: string) {
  return {
    case_id: `CASE-${String(i).padStart(5, '0')}`,
    patient_name: name,
    species: 'canine',
    modality: 'MR',
    anatomical_region: 'BRAIN',
    status: 'approved',
    created_at: new Date(Date.UTC(2026, 0, 1) + (TOTAL - i) * 60_000).toISOString(),
  }
}

test('search reaches cases beyond the loaded pages', async ({ page }) => {
  const searches: string[] = []
  await page.route(/\/api\/v1\/cases\?/, async (route) => {
    const url = new URL(route.request().url())
    const headers = { 'content-type': 'application/json', 'x-total-count': String(TOTAL), 'access-control-expose-headers': 'X-Total-Count' }
    const q = url.searchParams.get('q')
    if (q) {
      searches.push(q)
      const hit = q.toLocaleLowerCase('tr') === 'zeytin-son' ? [row(TOTAL, 'Zeytin-Son')] : []
      return route.fulfill({ status: 200, headers: { ...headers, 'x-total-count': String(hit.length) }, body: JSON.stringify(hit) })
    }
    const limit = Number(url.searchParams.get('limit') || 250)
    const offset = Number(url.searchParams.get('offset') || 0)
    const rows = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, k) => row(offset + k + 1, `Hasta ${offset + k + 1}`))
    return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) })
  })

  await loginAsVet(page)
  await page.goto('/vakalar')
  // The newest page is on screen; the old case is not among the loaded rows.
  await expect(page.getByText('Hasta 1', { exact: true }).first()).toBeVisible({ timeout: 30_000 })

  await page.getByRole('searchbox').first().fill('Zeytin-Son')
  await expect(page.getByText('Zeytin-Son').first()).toBeVisible({ timeout: 15_000 })
  expect(searches).toContain('Zeytin-Son')
})
