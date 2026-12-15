#!/usr/bin/env node
// Numbers for the workflow review: node scripts/quality/metrics.mjs [--since 2026-11-15] [--until 2026-12-31]
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { git, isTest, stateDir } from './lib.mjs'

const option = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback)
const since = option('--since', new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))
const until = option('--until', 'now')
const commits = git(['log', 'origin/main', '--no-merges', `--since=${since}`, `--until=${until}`, '--name-only', '--format=%x1e%s%x1f']).split('\x1e').slice(1).map((c) => {
  const [subject, files] = c.split('\x1f')
  return { subject, files: files.trim().split('\n').filter(Boolean) }
})
const product = (f) => /^(src|backend\/app)\//.test(f) && !isTest(f) && !f.startsWith('src/i18n/')
const fixes = commits.filter((c) => /^fix/.test(c.subject) && c.files.some(product))
const feats = commits.filter((c) => /^feat/.test(c.subject))
const tested = fixes.filter((c) => c.files.some(isTest))
const hot = {}
for (const c of fixes) for (const f of c.files.filter(product)) hot[f] = (hot[f] || 0) + 1
const dir = stateDir()
const load = (prefix) => readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
const runs = load('verify-')
const audits = load('audit-')
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a')
console.log(`since ${since}: ${commits.length} commits on main, ${feats.length} feat, ${fixes.length} product fixes`)
console.log(`fixes per feature: ${feats.length ? (fixes.length / feats.length).toFixed(2) : 'n/a'}`)
console.log(`fixes that came with a test: ${tested.length}/${fixes.length} (${pct(tested.length, fixes.length)})`)
console.log(`most fixed: ${Object.entries(hot).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f, n]) => `${f} ${n}`).join(', ')}`)
console.log(`verify on this machine: ${runs.length} versions, ${pct(runs.filter((r) => r.result === 'passed').length, runs.length)} passed`)
console.log(`audits on this machine: ${audits.length}, ${audits.filter((a) => a.verdict === 'REJECT').length} rejected`)
