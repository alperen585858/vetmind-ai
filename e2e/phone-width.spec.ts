import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

// Lists only grow too wide when they hold something: an empty database hid two faults.
test.beforeAll(async ({ request }) => {
  for (const n of [1, 2, 3]) {
    const res = await request.post(`${API}/cases`, {
      data: {
        patient_name: `Uzun İsimli Hasta ${n} ${Date.now().toString(36)}`,
        species: 'canine',
        modality: 'MR',
        anatomical_region: 'BRAIN',
        clinical_history: 'Synthetic layout E2E.',
        scenario: 'brain_mri_suspected',
      },
    })
    expect(res.ok(), await res.text()).toBeTruthy()
    expect((await request.post(`${API}/cases/${(await res.json()).case_id}/analyze`)).ok()).toBeTruthy()
  }
})

/** Nobody should have to push a page sideways on a small phone to reach its buttons. */
const PAGES: Record<string, string[]> = {
  'vet@demo.local': ['/', '/vakalar', '/vakalar/yeni', '/ayarlar'],
  'expert@demo.local': ['/', '/kuyruk', '/ai-tekrar', '/vakalar'],
  'clinic-owner@demo.local': ['/', '/ekibim', '/radyologlarim', '/vakalar'],
  'admin@demo.local': ['/', '/kullanicilar', '/faturalama', '/sistem', '/model-performansi', '/bilgi-tabani'],
}

for (const [email, paths] of Object.entries(PAGES)) {
  test(`${email.split('@')[0]}: no page is wider than a small phone`, async ({ page }) => {
    await loginAs(page, email)
    await page.setViewportSize({ width: 360, height: 740 })
    for (const path of paths) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached()
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined)
      const { shown, needed } = await page.evaluate(() => ({
        shown: document.documentElement.clientWidth,
        needed: document.documentElement.scrollWidth,
      }))
      expect(needed, path).toBeLessThanOrEqual(shown)
    }
  })
}
