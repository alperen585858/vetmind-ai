import { expect, type Page } from '@playwright/test'

export async function openDicomUpload(page: Page) {
  await page.goto('/dicom-yukle')
  await expect(page.getByRole('heading', { name: /^DICOM Yükle/i })).toBeVisible({ timeout: 15_000 })
}

/** Load Brain MRI synthetic fixtures into the viewer (does not analyze yet). */
export async function loadBrainMriDemo(page: Page) {
  await page.getByRole('button', { name: /Brain MRI/i }).first().click()
  const viewer = page.getByRole('application', { name: 'DICOM görüntüleyici' })
  await expect(viewer).toBeVisible({ timeout: 30_000 })
  await expect(viewer.locator('canvas').first()).toBeVisible({ timeout: 30_000 })
  await expect(viewer.getByText(/Kesit\s*\d+\s*\/\s*\d+/).first()).toBeVisible({ timeout: 15_000 })
}

export async function navigateSlices(page: Page) {
  const viewer = page.getByRole('application', { name: 'DICOM görüntüleyici' })
  const overlay = viewer.getByText(/Kesit\s*\d+\s*\/\s*\d+/)
  await expect(overlay.first()).toBeVisible({ timeout: 15_000 })
  const before = (await overlay.first().textContent()) ?? ''
  await page.getByRole('button', { name: 'Sonraki kesit' }).first().click()
  await expect
    .poll(async () => (await overlay.first().textContent()) ?? '', { timeout: 10_000 })
    .not.toBe(before)
  await page.getByRole('button', { name: 'Önceki kesit' }).first().click()
}

export async function fillConsentAndPatient(page: Page, patientName: string) {
  await page.getByLabel(/Hasta adı/i).fill(patientName)
  // Consent checkbox by accessible name (wording changed over time; "ön değerlendirme" stays).
  await page.getByRole('checkbox', { name: /ön değerlendirme/i }).check()
}

/** Metadata preview → accept suggestion → run mock analysis → land on processing. */
export async function confirmAndRunDemoAnalysis(page: Page, patientName: string) {
  await fillConsentAndPatient(page, patientName)

  const previewBtn = page.getByRole('button', { name: /Demo metadata önizle|Metadata önizle/i }).first()
  if (await previewBtn.isEnabled()) {
    await previewBtn.click()
    await expect(page.getByText(/Sınıflandırma|MR\s*\/\s*BRAIN|Metadata hazır/i).first()).toBeVisible({
      timeout: 25_000,
    })
    // With a suggestion on screen the summary no longer says it is still waiting for one.
    await expect(page.getByText('Sınıflandırma bekleniyor', { exact: true })).toHaveCount(0)
  }

  const accept = page.getByText('Öneriyi kabul et')
  if (await accept.count()) {
    const box = accept.locator('xpath=preceding-sibling::input[1]')
    if (await box.count()) await box.check()
    else await page.locator('label').filter({ hasText: 'Öneriyi kabul et' }).locator('input').check()
  }

  const analyzeBtn = page.getByRole('button', { name: /Analize gönder|Demo analize devam et/i })
  await expect(analyzeBtn).toBeEnabled({ timeout: 20_000 })
  await analyzeBtn.click()
  // Deterministic readiness: navigate to processing OR surface a toast error (no sleep).
  const processing = page.waitForURL(/\/vakalar\/case-[a-z0-9]+\/isleme/, { timeout: 60_000 })
  const errorToast = page
    .getByText(/Analiz başlatılamadı|Backend.*ulaşılamıyor|DICOM.*başarısız/i)
    .first()
    .waitFor({ state: 'visible', timeout: 60_000 })
    .then(() => {
      throw new Error('Demo analyze failed before navigation (error toast visible)')
    })
  await Promise.race([processing, errorToast])
  const caseId = page.url().match(/vakalar\/(case-[a-z0-9]+)/)?.[1]
  if (!caseId) throw new Error('case id missing from processing URL')
  return caseId
}

/** Processing page reached its terminal state. (The "DEMO / MOCK ANALYSIS" badge was removed
 * on purpose in f887f85; demo provenance is checked on the case page instead.) */
export async function expectMockProcessing(page: Page) {
  await expect(page.getByText(/Analiz tamamlandı|Analysis complete/i).first()).toBeVisible({ timeout: 20_000 })
  // A finished analysis moves the stepper on to the specialist; it no longer says "AI İşliyor".
  await expect(page.locator('[aria-current="step"]').first()).toContainText(/Uzman Onayı Bekleniyor/)
}

/** Canonical expert path: RadiologistWorkspace (/calisma). /inceleme redirects here. */
export async function openExpertReviewForCase(page: Page, caseId: string) {
  await page.goto(`/vakalar/${caseId}/calisma`)
  // Hydration after full navigation (memory state is empty on hard goto).
  await expect(
    page.getByText(/Çalışma alanı|Taslak|Bulgular|Onayla|Rapor/i).first(),
  ).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: /^Onayla$/i })).toBeVisible({
    timeout: 30_000,
  })
}

/**
 * The approve dialog asks for a tick when the report is the untouched AI draft or no image
 * was shown, one per contradiction note and one for open serious warnings. Ticks each that is
 * there (after the notes have loaded); returns whether the AI-draft tick was there.
 */
export async function acknowledgeApprovalWarnings(page: Page): Promise<boolean> {
  // The notes are looked up when the dialog opens; wait until the look is done.
  await expect(page.getByText('Metin kontrol ediliyor…')).toHaveCount(0, { timeout: 15_000 })
  for (const box of await page.getByRole('checkbox', { name: /bu haliyle onaylıyorum/ }).all()) await box.check()
  const ack = page.getByRole('checkbox', { name: /Gördüm, raporu yine de onaylıyorum/ })
  if (!(await ack.isVisible())) return false
  await ack.check()
  return true
}

export async function approveReport(page: Page) {
  await page.getByRole('button', { name: /^Onayla$/i }).click()
  // Confirm modal
  await expect(page.getByRole('button', { name: /Onayı onayla/i })).toBeVisible({ timeout: 10_000 })
  await acknowledgeApprovalWarnings(page)
  await page.getByRole('button', { name: /Onayı onayla/i }).click()
  // With another waiting case the workspace offers it first; the report is the other choice.
  const openReport = page.getByRole('button', { name: 'Raporu aç' })
  await expect.poll(async () => /\/raporlar\//.test(page.url()) || (await openReport.isVisible()), { timeout: 30_000 }).toBeTruthy()
  if (await openReport.isVisible()) await openReport.click()
  await page.waitForURL(/\/raporlar\//, { timeout: 30_000 })
}

export async function openCaseHistory(page: Page, caseId: string) {
  await page.goto(`/vakalar/${caseId}?tab=gecmis`)
  await expect(page.getByText(/Rapor sürümleri|İşlem Geçmişi|sürüm/i).first()).toBeVisible({
    timeout: 20_000,
  })
}
