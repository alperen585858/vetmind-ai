import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { loginAs } from './helpers/auth'

/**
 * #344: Turkish outside the entry bundle arrives as its own chunk. No page may show a key name
 * ("cases.title") instead of its text, neither while it loads nor after.
 */
const tr = JSON.parse(readFileSync(new URL('../src/i18n/tr.json', import.meta.url), 'utf8')) as Record<string, unknown>
const KEY = new RegExp(`\\b(?:${Object.keys(tr).join('|')})\\.[A-Za-z][A-Za-z0-9_]*\\b`)

const PAGES: Record<string, string[]> = {
  'vet@demo.local': ['/', '/vakalar', '/vakalar/yeni', '/hastalar', '/mesajlar', '/raporlar', '/ayarlar'],
  'expert@demo.local': ['/', '/kuyruk', '/vakalar', '/ai-tekrar'],
  'clinic-owner@demo.local': ['/', '/ekibim', '/radyologlarim', '/vakalar'],
  'admin@demo.local': ['/', '/kullanicilar', '/sistem', '/guvenlik', '/model-performansi', '/bilgi-tabani'],
}

async function keysOnScreen(page: Page): Promise<string[]> {
  // Raw data that happens to look like a key (an unlabelled audit event type) is marked data-raw.
  const text = await page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement
    body.querySelectorAll('[data-raw]').forEach((el) => el.remove())
    document.body.append(body)
    body.style.position = 'absolute'
    const out = body.innerText
    body.remove()
    return out
  })
  return text
    .split('\n')
    .filter((line) => KEY.test(line))
    .slice(0, 5)
}

test('sign-in page shows texts, not key names', async ({ page }) => {
  await page.goto('/giris')
  await expect(page.getByRole('button', { name: /Giriş yap/i })).toBeVisible()
  expect(await keysOnScreen(page)).toEqual([])
})

for (const [email, paths] of Object.entries(PAGES)) {
  test(`no key names on ${email}'s pages`, async ({ page }) => {
    await loginAs(page, email)
    for (const path of paths) {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      expect(await keysOnScreen(page), path).toEqual([])
    }
  })
}
