import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type Page } from '@playwright/test'
import { loginAs } from '../helpers/auth'

const OUT = fileURLToPath(new URL('../../artifacts/ui/', import.meta.url)) // ignored by git
const label = process.env.SHOTS ?? 'now'
if (!/^[\w-]+$/.test(label)) throw new Error('SHOTS is a plain name such as "before" or "after"')

/** Seeded demo patients: Duman has an approved report, Paşa waits for the radiologist. */
const SCREENS = {
  vet: { home: '/', cases: '/vakalar', case_ready: '/vakalar/{Duman}', case_waiting: '/vakalar/{Paşa}', report: '/raporlar/{Duman}', new_case: '/vakalar/yeni' },
  expert: { home: '/', queue: '/kuyruk', reading_room: '/vakalar/{Paşa}/calisma' },
  'clinic-owner': { home: '/', cases: '/vakalar' },
  admin: { home: '/' },
}
const SIZES = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 } }

/** Newest seeded case of each patient, read as the signed-in demo user. */
async function caseIds(page: Page, role: string): Promise<Record<string, string>> {
  const rows = await page.evaluate(async (demoRole) => {
    const reply = await fetch('/api/v1/cases', { headers: { 'X-VetMind-Demo-Role': demoRole } })
    if (!reply.ok) throw new Error(`cases: ${reply.status}`)
    const body = await reply.json()
    return (Array.isArray(body) ? body : body.items) as { case_id: string; patient_name: string; created_at: string }[]
  }, role)
  return Object.fromEntries([...rows].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((row) => [row.patient_name, row.case_id]))
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)))
  })
}

/** Numbers that a nicer picture must not make worse. */
const measure = (page: Page) => page.evaluate(() => {
  const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
  const all = [...document.querySelectorAll('main *')].filter(shown)
  const inView = (e: Element) => { const r = e.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0 }
  const areas = all.filter((e) => e.tagName === 'CANVAS').map((e) => { const r = e.getBoundingClientRect(); return Math.max(0, r.width) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) })
  return {
    'page height': document.documentElement.scrollHeight,
    'sideways overflow': document.documentElement.scrollWidth - innerWidth,
    'texts under 12px': all.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 12 && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent?.trim())).length,
    'buttons and links on first screen': all.filter((e) => e.matches('button,a[href]') && inView(e)).length,
    'study image, % of screen': Math.round((1000 * Math.max(0, ...areas)) / (innerWidth * innerHeight)) / 10,
  }
})

for (const [role, screens] of Object.entries(SCREENS)) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test(`${role} ${size}`, async ({ browser }) => {
      const dir = join(OUT, label)
      mkdirSync(dir, { recursive: true })
      const context = await browser.newContext({ viewport })
      const page = await context.newPage()
      await loginAs(page, `${role}@demo.local`)
      const ids = Object.values(screens).some((path) => path.includes('{')) ? await caseIds(page, role) : {}
      for (const [name, path] of Object.entries(screens)) {
        await page.goto(path.replace(/\{(.+)\}/, (_, patient: string) => {
          if (!ids[patient]) throw new Error(`no seeded case for ${patient}`)
          return ids[patient]
        }))
        if (name === 'reading_room') await page.locator('main canvas').first().waitFor()
        await settle(page)
        const file = join(dir, `${role}_${name}_${size}`)
        await page.screenshot({ path: `${file}.png` })
        writeFileSync(`${file}.json`, JSON.stringify(await measure(page)))
        await page.screenshot({ path: `${file}_full.png`, fullPage: true })
      }
      await context.close()
    })
  }
}

/** artifacts/ui/compare.html: every screen that exists in both sets, side by side with its numbers. */
test.afterAll(() => {
  const [before, after] = [join(OUT, 'before'), join(OUT, 'after')]
  if (label !== 'after' || !existsSync(before)) return
  const names = readdirSync(after).filter((f) => f.endsWith('.json') && existsSync(join(before, f))).map((f) => f.slice(0, -5))
  const rows = names.map((name) => {
    const [was, is] = [before, after].map((dir) => JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as Record<string, number>)
    const numbers = Object.keys(is).filter((k) => was[k] !== is[k]).map((k) => `${k}: ${was[k]} → <b>${is[k]}</b>`).join(' · ') || 'same numbers'
    return `<h2>${name}</h2><p>${numbers}</p><div>${['before', 'after'].map((d) => `<a href="${d}/${name}_full.png"><img src="${d}/${name}.png" alt="${d}"></a>`).join('')}</div>`
  })
  writeFileSync(join(OUT, 'compare.html'), `<!doctype html><meta charset="utf-8"><title>Before and after</title><style>body{font:15px system-ui;margin:24px}div{display:flex;gap:16px;align-items:flex-start}a{flex:1}img{width:100%;border:1px solid #ccd}</style>${rows.join('')}`)
})
