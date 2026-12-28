import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'
import { seedAnnotatedCase } from './helpers/annotation'

/**
 * A server that is briefly unavailable is not "nothing here": the screens say it could not
 * load, keep what they had and offer a retry (#281, #282, #283).
 */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

test('patient page: an outage offers a retry, a missing record says not found (#281)', async ({ page, request }) => {
  const name = `Kesinti-${Date.now().toString(36)}`
  const res = await request.post(`${API}/patients`, { data: { name, species: 'canine' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const id = (await res.json()).patient_id as string

  await loginAsVet(page)
  let down = true
  await page.route('**/api/v1/patients/*/studies', (route) =>
    down ? route.fulfill({ status: 503, body: '{"detail":"unavailable"}', contentType: 'application/json' }) : route.continue(),
  )
  await page.goto(`/hastalar/${id}`)
  await expect(page.getByText('Hasta bilgileri şu an yüklenemedi')).toBeVisible()
  await expect(page.getByText('Hasta bulunamadı')).toHaveCount(0)
  down = false
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()

  await page.unroute('**/api/v1/patients/*/studies')
  await page.goto('/hastalar/pat-does-not-exist')
  await expect(page.getByText('Hasta bulunamadı')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Yeniden dene' })).toHaveCount(0)
})

test('notification bell: a failed refresh is not "no notifications" (#282)', async ({ page }) => {
  await loginAsVet(page)
  await page.route('**/api/v1/notifications*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 503, body: '{"detail":"unavailable"}', contentType: 'application/json' })
      : route.continue(),
  )
  await page.goto('/vakalar')
  await page.getByRole('button', { name: /Bildirimler/ }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Bildirimler şu an alınamadı' })).toBeVisible()
  await expect(page.getByText('Bildirim yok')).toHaveCount(0)
})

test('messages on a phone: a conversation that cannot open keeps the way back (#283)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await loginAsVet(page)
  await page.goto('/mesajlar/thread-does-not-exist')
  const failed = page.getByRole('alert').filter({ hasText: 'Konuşma açılamadı' })
  await expect(failed).toBeVisible()
  await expect(failed.getByRole('button', { name: 'Yeniden dene' })).toBeVisible()
  await failed.getByRole('button', { name: 'Konuşmalara dön' }).click()
  await expect(page).toHaveURL(/\/mesajlar$/)
})

const unavailable = { status: 503, body: '{"detail":"unavailable"}', contentType: 'application/json' }

test('radiologist change: a list that cannot load is not "nobody can take it"', async ({ page, request }) => {
  const { caseId } = await seedAnnotatedCase(request)
  await loginAsVet(page)
  let down = true
  await page.route('**/api/v1/cases/*/assignable-reviewers', (route) => (down ? route.fulfill(unavailable) : route.continue()))
  await page.goto(`/vakalar/${caseId}`)
  await page.getByRole('button', { name: /^(Değiştir|Radyolog ata)$/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('Radyolog listesi yüklenemedi')
  await expect(dialog.getByText('başka aktif radyolog yok')).toHaveCount(0)
  down = false
  await dialog.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
})

test('case history: events that cannot load are said, not an empty history', async ({ page, request }) => {
  const { caseId } = await seedAnnotatedCase(request)
  await loginAsVet(page)
  let down = true
  await page.route('**/api/v1/cases/*/activity', (route) => (down ? route.fulfill(unavailable) : route.continue()))
  await page.goto(`/vakalar/${caseId}?tab=gecmis`)
  const failed = page.getByRole('alert').filter({ hasText: 'Vaka geçmişinin bir kısmı yüklenemedi' })
  await expect(failed).toBeVisible({ timeout: 20_000 })
  down = false
  await failed.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(failed).toHaveCount(0)
})

test('case list cards: counts that cannot load show no false all-clear', async ({ page }) => {
  await loginAsVet(page)
  await page.route('**/api/v1/cases/counts*', (route) => route.fulfill(unavailable))
  await page.goto('/vakalar')
  const cards = page.getByRole('tablist')
  await expect(cards.getByRole('tab').first()).toContainText('—')
  await expect(cards.getByText('Sorunlu vaka yok')).toHaveCount(0)
})

test('messages: a failed "read" mark keeps the open conversation', async ({ page }) => {
  await loginAsVet(page)
  await page.goto('/mesajlar')
  await page.getByRole('button', { name: 'Yeni Konuşma' }).first().click()
  await page.getByRole('option', { name: /Destek ekibi/ }).click()
  const subject = `Okundu-${Date.now().toString(36)}`
  await page.getByRole('dialog').getByLabel('Konu', { exact: true }).fill(subject)
  await page.getByLabel('Mesaj', { exact: true }).fill('Okundu işareti denemesi')
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/messages\/threads$/.test(r.url()))
  await page.getByRole('dialog').getByRole('button', { name: 'Gönder' }).click()
  const threadId = ((await (await created).json()) as { thread: { thread_id: string } }).thread.thread_id

  // The thread now looks unread, and marking it read fails.
  let readTried = false
  await page.route('**/api/v1/messages/threads/*/read', (route) => {
    readTried = true
    return route.fulfill(unavailable)
  })
  await page.route(/\/api\/v1\/messages\/threads\/[^/?]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json()
    if (!Array.isArray(body?.messages)) return route.fulfill({ response: res })
    body.messages = body.messages.map((m: Record<string, unknown>) => ({ ...m, unread: true }))
    return route.fulfill({ status: res.status(), json: body })
  })
  await page.goto('/mesajlar')
  await page.goto(`/mesajlar/${threadId}`)
  await expect.poll(() => readTried, { timeout: 15_000 }).toBe(true)
  await expect(page.getByText('Okundu işareti denemesi').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Konuşma açılamadı')).toHaveCount(0)
})
