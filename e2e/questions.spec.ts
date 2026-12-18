import { expect, test } from '@playwright/test'
import { loginAsVet, switchRole } from './helpers/auth'
import { confirmAndRunDemoAnalysis, expectMockProcessing, loadBrainMriDemo, openDicomUpload } from './helpers/workflow'

/** The way a user looks for it: from the menu, without opening a case first. */
test('vet asks from the menu, the radiologist answers from the menu, the answer comes back', async ({ page }) => {
  const patient = `E2E-Soru-${Date.now().toString(36)}`
  const question = `Kesit kalınlığı yeterli mi? ${patient}`
  const answer = `Yeterli, ek çekim gerekmez. ${patient}`
  const menu = page.getByRole('navigation', { name: 'Ana menü' })
  const card = page.getByTestId('question').filter({ hasText: question })

  await loginAsVet(page)
  await openDicomUpload(page)
  await loadBrainMriDemo(page)
  await confirmAndRunDemoAnalysis(page, patient)
  await expectMockProcessing(page)

  await menu.getByRole('link', { name: 'Uzmana Sor' }).click()
  await expect(page).toHaveURL(/\/sorular$/)
  await page.getByRole('button', { name: 'Uzmana soru sor' }).click()
  const dialog = page.getByRole('dialog', { name: 'Uzmana soru sor' })
  await dialog.getByLabel('Hangi hasta hakkında?').fill(patient)
  await dialog.getByRole('button', { name: new RegExp(patient) }).click()
  await dialog.getByLabel('Sorunuz').fill(question)
  await dialog.getByRole('button', { name: 'Gönder' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: /Yanıt bekleniyor/ })).toBeVisible()
  await expect(card).toBeVisible()
  await expect(card.getByLabel('Yanıtınız')).toHaveCount(0)

  await switchRole(page, 'Uzman Veteriner Radyolog')
  await expect(menu.getByRole('link', { name: /Veteriner Soruları\s*\d+/ })).toBeVisible()
  await menu.getByRole('link', { name: /Veteriner Soruları/ }).click()
  await card.getByLabel('Yanıtınız').fill(answer)
  await card.getByRole('button', { name: 'Yanıtı gönder' }).click()
  await expect(card.getByTestId('question-reply')).toContainText(answer)

  await switchRole(page, 'Veteriner Hekim')
  await expect(menu.getByRole('link', { name: /Uzmana Sor\s*\d+/ })).toBeVisible()
  await menu.getByRole('link', { name: /Uzmana Sor/ }).click()
  await expect(card.getByTestId('question-reply')).toContainText(answer)
  await expect(card.getByText('Yeni', { exact: true })).toBeVisible()
  // Seen: the number leaves the menu, and the answer is not new on the next visit.
  await expect(menu.getByRole('link', { name: 'Uzmana Sor', exact: true })).toBeVisible()
  await page.reload()
  await expect(card.getByTestId('question-reply')).toContainText(answer)
  await expect(card.getByText('Yeni', { exact: true })).toHaveCount(0)
})

test('an outage offers a retry instead of "no questions"', async ({ page }) => {
  await loginAsVet(page)
  await page.route('**/api/v1/questions', (route) => route.fulfill({ status: 503, body: '{}' }))
  await page.goto('/sorular')
  await expect(page.getByRole('alert')).toContainText('Sorular yüklenemedi.')
  await expect(page.getByText('Henüz soru yok')).toHaveCount(0)
  await page.unroute('**/api/v1/questions')
  await page.getByRole('button', { name: 'Yeniden dene' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
})
