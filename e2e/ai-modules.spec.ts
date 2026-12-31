import { expect, test, type Page } from '@playwright/test'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginAsVet } from './helpers/auth'

/** The screens say before sending whether the AI writes a draft. The test server has no limit, so the list is set here. */
const LIMIT = {
  limited: true,
  modules: [{ module_id: 'feline-brain-mr', species: 'feline', region: 'BRAIN', modality: 'MR' }],
}
const NO_AI = 'Bu tetkikte yapay zekâ desteği henüz yok. Vakanız doğrudan uzmana gider.'

async function limitTo(page: Page, body: unknown) {
  await page.route('**/api/v1/ai-modules', (route) => route.fulfill({ json: body }))
}

async function toSummary(page: Page, species: 'Kedi' | 'Köpek') {
  await page.goto('/vakalar/yeni')
  await page.getByPlaceholder('ör. Paşa').fill('Modül Test')
  // A dog is the form's own first choice.
  if (species === 'Kedi') await page.getByRole('button', { name: 'Kedi', exact: true }).click()
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'İleri', exact: true }).click()
}

test('new case: a dog goes to the specialist, a cat waits for the region', async ({ page }) => {
  await limitTo(page, LIMIT)
  await loginAsVet(page)
  await toSummary(page, 'Köpek')
  await expect(page.getByText(NO_AI)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Uzmana Gönder' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('new-case.png'), fullPage: true })

  await toSummary(page, 'Kedi')
  await expect(page.getByText(/yalnızca şu tetkikte hazırlanır: kedi kafa MR/)).toBeVisible()
  await expect(page.getByText(NO_AI)).toHaveCount(0)
})

test('new case: without a limit the general text stays', async ({ page }) => {
  await limitTo(page, { limited: false, modules: [] })
  await loginAsVet(page)
  await toSummary(page, 'Köpek')
  await expect(page.getByText(/AI ön değerlendirme çalışır/)).toBeVisible()
})

test('DICOM upload: a region the files do not name is asked for, not preset to brain', async ({ page }) => {
  await limitTo(page, LIMIT)
  await loginAsVet(page)
  await page.goto('/dicom-yukle')
  await page.getByLabel('Hasta adı').fill('Modül Test')
  await page.getByLabel('Tür').selectOption({ label: 'Kedi' })
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'a.dcm', mimeType: 'application/dicom',
    buffer: Buffer.from(syntheticDicom({ rows: 2, cols: 2, samples: [1, 2, 3, 4], studyInstanceUid: '1.2.9', seriesInstanceUid: '1.2.9.0', sopInstanceUid: '1.2.9.1' })),
  })
  await page.getByRole('button', { name: 'Metadata önizle' }).last().click()
  const region = page.locator('select').filter({ has: page.locator('option[value="THORACOLUMBAR"]') })
  await expect(region).toHaveValue('')
  await expect(page.getByText(/yalnızca şu tetkikte hazırlanır: kedi kafa MR/)).toBeVisible()
  await region.selectOption('THORACOLUMBAR')
  await expect(page.getByText(NO_AI)).toBeVisible()
  await region.selectOption('BRAIN')
  await expect(page.getByText('Bu tetkik için yapay zekâ ön taslağı hazırlanır. Raporu uzman onaylar.')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('dicom.png'), fullPage: true })
})
