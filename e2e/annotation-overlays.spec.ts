import { expect, test } from '@playwright/test'
import {
  approveAndMarkForTraining,
  exportTraining,
  openAnnotationWorkspace,
  seedAnnotatedCase,
  verifyEvidenceViaApi,
} from './helpers/annotation'

/**
 * P1.10 — annotation overlays / edit / verify / export (synthetic, no Gemini).
 */
test.describe.configure({ mode: 'serial' })

test.describe('Annotation overlays (P1.6–P1.9)', () => {
  test('multi-overlay, toggle, ungrounded filter, draw save, verify→export', async ({
    page,
    request,
  }) => {
    const seeded = await seedAnnotatedCase(request, { ungrounded: true })
    expect(seeded.evidenceIds.length).toBeGreaterThanOrEqual(2)

    await openAnnotationWorkspace(page, seeded.caseId)

    // Findings panel labels
    await expect(page.getByText(/^F1$/).first()).toBeVisible({ timeout: 20_000 })

    // Overlay switch (reading room, Dec 2026): a checkbox; the boxes are painted on the canvas.
    const overlayToggle = page.getByRole('checkbox', { name: /AI işaretlerini görüntüde göster/ })
    await expect(overlayToggle).toBeVisible({ timeout: 30_000 })
    await expect(overlayToggle).toBeChecked()

    // Both seeded boxes carry a SOP, so both appear as marks on the slice slider; the
    // ungrounded one (no SOP) does not. Poll: marks appear once frames hydrate.
    if (seeded.sop) {
      await expect
        .poll(async () => page.getByRole('button', { name: /^F1 · .* · kesit \d+/ }).count(), { timeout: 45_000 })
        .toBeGreaterThanOrEqual(2)
    }

    // Toggle off → unchecked; back on.
    await overlayToggle.uncheck()
    await expect(overlayToggle).not.toBeChecked()
    await overlayToggle.check()
    await expect(overlayToggle).toBeChecked()

    // Annotate tool present
    const bboxTool = page.getByRole('button', { name: /Anotasyon kutusu|BBox/i })
    await expect(bboxTool).toBeVisible({ timeout: 15_000 })
    await bboxTool.click()

    const viewer = page.getByRole('application', { name: /DICOM/i }).or(page.locator('canvas').first())
    // The main image canvas: the viewer draws it first (thumbnails come after).
    const canvas = page.getByRole('application', { name: 'DICOM görüntüleyici' }).locator('canvas').first()
    await expect(canvas).toBeVisible({ timeout: 30_000 })
    await canvas.scrollIntoViewIfNeeded()
    const box = await canvas.boundingBox()
    expect(box).toBeTruthy()
    if (box) {
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45)
      await page.mouse.up()
      const save = page.getByRole('button', { name: /^Kaydet$/i })
      if (await save.isVisible({ timeout: 5_000 }).catch(() => false)) {
        // A new box needs a finding before it can be saved (it becomes a training label).
        const which = page.getByRole('combobox', { name: /Bu işaret hangi bulgu|Which finding is this/i })
        await which.selectOption({ index: 1 })
        await expect(save).toBeEnabled()
        await save.click()
        await expect(save).toBeHidden({ timeout: 15_000 })
      }
    }

    // Verify UI (expert) + export count. Training verification sits in each mark's
    // collapsed "Ayrıntılar" section (reading room, Dec 2026).
    const details = page.locator('summary', { hasText: 'Ayrıntılar' })
    await expect(details.first()).toBeVisible({ timeout: 15_000 })
    for (const summary of await details.all()) await summary.click()
    const verifyBtn = page.getByRole('button', { name: /Eğitim için doğrula|Verify for training/i }).first()
    await expect(verifyBtn).toBeVisible({ timeout: 15_000 })
    await verifyBtn.click()
    await expect(page.getByText(/^(Doğrulandı|Verified)/i).first()).toBeVisible({ timeout: 15_000 })

    // Ensure at least one evidence verified via API for deterministic export assert
    await verifyEvidenceViaApi(request, seeded.caseId, seeded.evidenceIds[0]!)
    // Not marked for training yet → nothing is exported, even with a verified box.
    expect((await exportTraining(request, seeded.caseId)).manifest.row_count).toBe(0)
    await approveAndMarkForTraining(request, seeded.caseId)
    const exported = await exportTraining(request, seeded.caseId)
    expect(exported.manifest.row_count).toBeGreaterThanOrEqual(1)
    expect(exported.rows.every((r) => !('patient_name' in r))).toBeTruthy()
    expect(exported.rows.every((r) => !String(r.patient_id).includes(' '))).toBeTruthy()

    // Ungrounded finding evidence exists in panel but does not force overlay draw without SOP
    await expect(page.getByText(/ungrounded E2E|E2E seeded mark/i).first()).toBeVisible()
    void viewer
  })
})
