import { expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginAsVet } from './helpers/auth'

test('DICOM upload page opens series beyond the first 96 files', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'vetmind-upload-'))
  try {
    const write = (dir: string, count: number, series: string) => {
      mkdirSync(join(root, dir))
      for (let i = 0; i < count; i++) {
        writeFileSync(join(root, dir, `IM${String(i).padStart(4, '0')}.dcm`), Buffer.from(syntheticDicom({
          rows: 2, cols: 2, samples: [i % 5, 1, 2, 3], seriesInstanceUid: series, sopInstanceUid: `${series}.${i}`,
        })))
      }
    }
    write('A', 110, '1.2.826.0.8.1')
    write('B', 20, '1.2.826.0.8.2')
    await loginAsVet(page)
    await page.goto('/dicom-yukle')
    await page.locator('input[webkitdirectory]').first().setInputFiles(root)

    await expect(page.getByTestId('dicom-viewer-budget')).toContainText('96 / 130', { timeout: 30_000 })
    // Series B is listed as its own series even before it is decoded.
    const seriesB = page.getByRole('button', { name: /20 görüntü/ })
    await expect(seriesB).toBeVisible()
    await seriesB.click()
    const slice = page.getByRole('button', { name: /B\/IM0003\.dcm/ }).first()
    await expect(slice).toContainText('meta')
    await slice.click()
    await expect(slice).not.toContainText('meta', { timeout: 30_000 })
    await expect(page.getByTestId('dicom-viewer-budget')).toContainText('116 / 130')
    // The viewer jumped to the picked slice of series B (4th of 20).
    const slider = page.getByRole('slider', { name: 'Kesit kaydırıcı' }) // 0-based range input
    await expect(slider).toHaveAttribute('max', '19')
    await expect(slider).toHaveValue('3')
    // The reader moves on; loading more files must not throw them back to slice 1 or to the old focus.
    await page.getByRole('button', { name: 'Sonraki kesit' }).first().click()
    await page.getByRole('button', { name: 'Sonraki kesit' }).first().click()
    await expect(slider).toHaveValue('5')
    // Load more finishes the remaining files of series A.
    await page.getByRole('button', { name: 'Daha fazla yükle' }).click()
    await expect(page.getByTestId('dicom-viewer-budget')).toHaveCount(0, { timeout: 30_000 })
    await expect(slider).toHaveAttribute('max', '19')
    await expect(slider).toHaveValue('5')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
