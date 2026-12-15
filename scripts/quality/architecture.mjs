#!/usr/bin/env node
// Enforces the import rules in docs/modularization.md. Old violations are listed in
// architecture-baseline.json; a new one fails, and the list may only shrink (--update).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ROOT } from './lib.mjs'

const BASELINE = join(dirname(fileURLToPath(import.meta.url)), 'architecture-baseline.json')
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))

/** "file -> imported module" for every import that breaks a rule. */
export function violation(file, spec) {
  if (!spec.startsWith('.')) return null
  const target = posix.normalize(posix.join(posix.dirname(file), spec))
  const from = file.match(/^src\/features\/([^/]+)\//)?.[1]
  const to = target.match(/^src\/features\/([^/]+)/)?.[1]
  if (to && file.startsWith('src/shared/')) return `${file} -> ${target}`
  if (from && to && from !== to) return `${file} -> ${target}`
  return null
}
export function scan(root = ROOT) {
  const found = new Set()
  for (const path of walk(join(root, 'src'))) {
    const file = relative(root, path).split(sep).join('/')
    if (!/\.tsx?$/.test(file) || isTestFile(file)) continue
    const text = readFileSync(path, 'utf8')
    for (const m of text.matchAll(/(import\s+type\b[^'"]*?|\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)) {
      const hit = m[1].startsWith('import type') ? null : violation(file, m[2])
      if (hit) found.add(hit)
    }
  }
  return [...found].sort()
}
const isTestFile = (file) => /\.test\.tsx?$/.test(file)
export function compare(found, baseline) {
  return { added: found.filter((x) => !baseline.includes(x)), gone: baseline.filter((x) => !found.includes(x)) }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const found = scan()
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const { added, gone } = compare(found, baseline)
  if (process.argv.includes('--update')) {
    if (added.length && baseline.length) { console.error(`The baseline may only shrink. New:\n  ${added.join('\n  ')}`); process.exit(1) }
    writeFileSync(BASELINE, JSON.stringify(found, null, 2) + '\n')
    console.log(`architecture: baseline now ${found.length}`)
  } else if (added.length || gone.length) {
    if (added.length) console.error(`New import rule violation (docs/modularization.md):\n  ${added.join('\n  ')}\nMove the shared part to src/shared or pass it in from src/app.`)
    if (gone.length) console.error(`Fixed, now remove from the baseline (architecture.mjs --update):\n  ${gone.join('\n  ')}`)
    process.exit(1)
  } else console.log(`architecture: ok (${found.length} known in baseline)`)
}
