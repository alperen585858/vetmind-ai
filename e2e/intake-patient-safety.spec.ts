import { expect, test, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginAsVet } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

async function goToUpload(page: Page) {
  await page.goto('/vakalar/yeni')
  await page.getByPlaceholder('ör. Paşa').fill('Intake Test')
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'İleri', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Klasör seç', exact: true })).toBeVisible()
}

test('new-case intake explains a rejected-only selection without a valid DICOM', async ({ page }) => {
  await loginAsVet(page)
  await goToUpload(page)
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'invalid-intake.dcm', mimeType: 'application/dicom', buffer: Buffer.from('not DICOM') })
  const result = page.getByTestId('dicom-selection-summary')
  await expect(result).toBeVisible()
  await expect(result).toContainText('invalid-intake.dcm')
  await expect(result.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
  await result.getByRole('button').click()
  await expect(result).not.toContainText('invalid-intake.dcm')
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'empty-intake.dcm', mimeType: 'application/dicom', buffer: Buffer.alloc(0) })
  await expect(result).toContainText('empty-intake.dcm')
  await expect(result.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
})

test('registered patient changes require a choice; restore and new-patient paths are distinct', async ({ page, request }) => {
  const name = `Identity-${Date.now().toString(36)}`
  const response = await request.post(`${API}/patients`, { data: { name, species: 'canine' } })
  expect(response.ok()).toBeTruthy()
  const record = await response.json()
  await loginAsVet(page)
  await page.goto('/vakalar/yeni')
  await page.getByLabel('Kayıtlı hasta ara').fill(name)
  await page.getByRole('button', { name: `${name} hastasını seç`, exact: true }).click()
  await page.getByPlaceholder('ör. Paşa').fill('Different animal')
  const conflict = page.getByTestId('patient-link-conflict')
  await expect(conflict).toBeVisible()
  await expect(conflict).toContainText(name)
  await expect(conflict).toContainText('Different animal')
  await expect(page.getByRole('button', { name: 'İleri', exact: true })).toBeDisabled()
  await conflict.getByRole('button', { name: 'Kayıtlı bilgilere dön', exact: true }).click()
  await expect(conflict).toHaveCount(0)
  await expect(page.getByPlaceholder('ör. Paşa')).toHaveValue(name)
  await page.getByRole('button', { name: 'Kedi', exact: true }).click()
  await expect(conflict).toBeVisible()
  await conflict.getByRole('button', { name: 'Farklı hasta olarak devam et', exact: true }).click()
  await expect(conflict).toHaveCount(0)
  await expect(page.getByLabel('Kayıtlı hasta ara')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Kedi', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const unchanged = await request.get(`${API}/patients/${record.patient_id}`)
  expect(await unchanged.json()).toMatchObject({ name, species: 'canine' })
})

test('explicit patient correction updates the API record and clears the guard', async ({ page, request }) => {
  const name = `Correction-${Date.now().toString(36)}`
  const response = await request.post(`${API}/patients`, { data: { name, species: 'canine', microchip: `chip-${name}` } })
  expect(response.ok()).toBeTruthy()
  const record = await response.json()
  await loginAsVet(page)
  await page.goto('/vakalar/yeni')
  await page.getByLabel('Kayıtlı hasta ara').fill(name)
  await page.getByRole('button', { name: `${name} hastasını seç`, exact: true }).click()
  const corrected = `${name}-corrected`
  await page.getByPlaceholder('ör. Paşa').fill(corrected)
  await page.getByTestId('patient-link-conflict').getByRole('button', { name: 'Kayıtlı hastayı güncelle', exact: true }).click()
  await expect(page.getByTestId('patient-link-conflict')).toHaveCount(0)
  await expect(page.getByText(`Kayıtlı hasta: ${corrected}`)).toBeVisible()
  await expect(page.getByRole('button', { name: 'İleri', exact: true })).toBeEnabled()
  const updated = await request.get(`${API}/patients/${record.patient_id}`)
  expect(await updated.json()).toMatchObject({ patient_id: record.patient_id, name: corrected, microchip: `chip-${name}` })
})


test('two animals with the same owner produce a patient warning from decoded files', async ({ page }) => {
  await loginAsVet(page)
  await goToUpload(page)
  const files = ['FINDIK', 'PAMUK'].map((animal, i) => ({
    name: `${animal}.dcm`, mimeType: 'application/dicom',
    buffer: Buffer.from(syntheticDicom({ rows: 2, cols: 2, samples: [1, 2, 3, 4], patientName: `YILMAZ^${animal}`, sopInstanceUid: `1.2.3.${i + 1}` })),
  }))
  await page.locator('input[type="file"]').first().setInputFiles(files)
  await expect(page.getByText(/Seçilen dosyalarda birden fazla hasta var:/)).toBeVisible()
  await expect(page.getByText(/Seçilen dosyalarda birden fazla hasta var:/)).toContainText('YILMAZ FINDIK')
  await expect(page.getByText(/Seçilen dosyalarda birden fazla hasta var:/)).toContainText('YILMAZ PAMUK')
})

test('removing one same-name folder file leaves the other selected', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'vetmind-intake-'))
  try {
    for (const [i, series] of ['T1', 'T2'].entries()) {
      mkdirSync(join(root, series))
      writeFileSync(join(root, series, 'IM000001.dcm'), Buffer.from(syntheticDicom({
        rows: 2, cols: 2, samples: [i, 1, 2, 3], sopInstanceUid: `1.2.4.${i + 1}`,
      })))
    }
    await loginAsVet(page)
    await goToUpload(page)
    await page.locator('input[webkitdirectory]').setInputFiles(root)
    const first = page.getByRole('button', { name: /T1\/IM000001\.dcm kaldır$/ })
    const second = page.getByRole('button', { name: /T2\/IM000001\.dcm kaldır$/ })
    await expect(first).toBeVisible()
    await expect(second).toBeVisible()
    await first.click()
    await expect(first).toHaveCount(0)
    await expect(second).toBeVisible()
    await second.click()
    await expect(second).toHaveCount(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a study beyond the viewer budget is fully checked and every series can be opened', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'vetmind-intake-'))
  try {
    // 110 slices of one dog, then a 20-slice series of another animal: past the first 96 files.
    const write = (dir: string, count: number, series: string, patientName: string) => {
      mkdirSync(join(root, dir))
      for (let i = 0; i < count; i++) {
        writeFileSync(join(root, dir, `IM${String(i).padStart(4, '0')}.dcm`), Buffer.from(syntheticDicom({
          rows: 2, cols: 2, samples: [i % 7, 1, 2, 3], seriesInstanceUid: series, sopInstanceUid: `${series}.${i}`, patientName,
        })))
      }
    }
    write('A', 110, '1.2.826.0.9.1', 'YILMAZ^FINDIK')
    write('B', 20, '1.2.826.0.9.2', 'DEMIR^KARABAS')
    await loginAsVet(page)
    await goToUpload(page)
    await page.locator('input[webkitdirectory]').setInputFiles(root)

    // The patient check reads every file's header, not just the decoded viewer budget.
    await expect(page.getByTestId('dicom-patient-check')).toContainText('DEMIR KARABAS', { timeout: 30_000 })
    await expect(page.getByTestId('dicom-viewer-budget')).toContainText('96 / 130')

    // Undecoded files are listed under their real series and open on demand.
    const seriesB = page.getByRole('button', { name: /20 görüntü/ })
    await expect(seriesB).toBeVisible()
    await seriesB.click()
    const slice = page.getByRole('button', { name: /B\/IM0005\.dcm/ }).first()
    await expect(slice).toContainText('meta')
    await slice.click()
    await expect(slice).not.toContainText('meta', { timeout: 30_000 })
    await expect(page.getByTestId('dicom-viewer-budget')).toContainText('116 / 130')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
