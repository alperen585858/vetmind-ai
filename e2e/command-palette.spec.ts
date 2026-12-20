import { expect, test, type Page } from '@playwright/test'
import { loginAsVet, switchRole } from './helpers/auth'

/**
 * Search from anywhere (Cmd+K / Ctrl+K): menu pages for every role, and for clinic roles the
 * cases and patients from the server's own list endpoints (same clinic scope as the lists).
 */
const CASE = {
  case_id: 'CASE-PALETTE-1',
  patient_name: 'Paletli Karabaş',
  species: 'canine',
  modality: 'MR',
  anatomical_region: 'BRAIN',
  status: 'approved',
  created_at: '2026-12-01T10:00:00Z',
}
const PATIENT = {
  patient_id: 'PAT-PALETTE-1',
  name: 'Paletli Karabaş',
  species: 'canine',
  breed: 'Kangal',
  dicom_patient_ids: [],
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
}

async function mockSearch(page: Page, { fail = false } = {}) {
  const queries: string[] = []
  const reply = (body: unknown) => (fail ? { status: 500, json: { code: 'internal', message: 'x' } } : { json: body })
  await page.route(/\/api\/v1\/cases\?.*\bq=/, (route) => {
    queries.push(new URL(route.request().url()).searchParams.get('q') ?? '')
    return route.fulfill({ ...reply([CASE]), headers: { 'X-Total-Count': '1' } })
  })
  await page.route(/\/api\/v1\/patients\?.*\bq=/, (route) => route.fulfill(reply([PATIENT])))
  return queries
}

const palette = (page: Page) => page.getByRole('dialog', { name: 'Ara' })
const searchButton = (page: Page) => page.getByRole('button', { name: 'Ara', exact: true })

/** The shortcut works once the shell is on screen. */
async function pressShortcut(page: Page) {
  await expect(searchButton(page)).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
}

test('vet finds a case with the keyboard and opens it', async ({ page }) => {
  const queries = await mockSearch(page)
  await loginAsVet(page)

  await pressShortcut(page)
  const dialog = palette(page)
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('combobox', { name: 'Ara' })
  await expect(input).toBeFocused()

  await input.fill('hasta')
  await expect(dialog.getByRole('option', { name: /Hastalar/ })).toBeVisible()

  await input.fill('Paletli')
  await expect(dialog.getByText('Vakalar', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('option', { name: /Paletli Karabaş.*Onaylandı/ })).toBeVisible()
  await expect(dialog.getByRole('option', { name: /Paletli Karabaş.*Kangal/ })).toBeVisible()
  expect(queries).toContain('Paletli')

  const caseOption = dialog.getByRole('option', { name: /Onaylandı/ })
  const patientOption = dialog.getByRole('option', { name: /Kangal/ })
  await expect(caseOption).toHaveAttribute('aria-selected', 'true')
  await input.press('ArrowDown')
  await expect(patientOption).toHaveAttribute('aria-selected', 'true')
  await input.press('ArrowUp')
  await expect(caseOption).toHaveAttribute('aria-selected', 'true')
  await input.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/vakalar\/CASE-PALETTE-1$/)
})

test('the button opens it, a patient opens by click, Escape closes', async ({ page }) => {
  await mockSearch(page)
  await loginAsVet(page)

  await searchButton(page).click()
  const dialog = palette(page)
  await dialog.getByRole('combobox').fill('Paletli')
  await dialog.getByRole('option', { name: /Kangal/ }).click()
  await expect(page).toHaveURL(/\/hastalar\/PAT-PALETTE-1$/)

  await searchButton(page).click()
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette(page)).toBeHidden()
  await expect(searchButton(page)).toBeFocused()
})

test('a failed search says so and still offers the pages', async ({ page }) => {
  await mockSearch(page, { fail: true })
  await loginAsVet(page)

  await pressShortcut(page)
  const dialog = palette(page)
  // Typed without Turkish letters, as on a keyboard without them.
  await dialog.getByRole('combobox').fill('iletisim')
  await expect(dialog.getByRole('status')).toHaveText(/yüklenemedi/)
  await expect(dialog.getByRole('option', { name: /İletişim/ })).toBeVisible()
})

test('the admin searches only the menu', async ({ page }) => {
  const queries = await mockSearch(page)
  await loginAsVet(page)
  await switchRole(page, 'Sistem Yöneticisi')

  await pressShortcut(page)
  const dialog = palette(page)
  await dialog.getByRole('combobox').fill('fatura')
  await expect(dialog.getByRole('option', { name: /Faturalama/ })).toBeVisible()
  await page.waitForTimeout(400)
  expect(queries).toEqual([])
  await expect(dialog.getByText('Vakalar', { exact: true })).toHaveCount(0)
})
