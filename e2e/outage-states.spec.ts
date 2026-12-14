import { expect, test } from '@playwright/test'
import { loginAsVet } from './helpers/auth'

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
