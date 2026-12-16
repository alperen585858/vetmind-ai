import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import core from './coreSections.json'
import tr from './tr.json'
import en from './en.json'

/**
 * #344: only ``coreSections.json`` ships in the entry bundle; the rest of the Turkish catalog
 * arrives with the first lazy page. Code that the entry loads statically (src/main.tsx and its
 * non-type imports, not lazy pages) may only use core sections, or it would show key names
 * until the rest arrives.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function entryFiles(): string[] {
  const seen = new Set<string>()
  const queue = [join(root, 'src/main.tsx')]
  const resolveSpec = (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null
    const base = resolve(dirname(from), spec)
    for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
      if (existsSync(c) && statSync(c).isFile()) return c
    }
    return null
  }
  while (queue.length) {
    const file = queue.pop() as string
    if (seen.has(file) || !/\.tsx?$/.test(file)) continue
    seen.add(file)
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/^\s*(import|export)\s([^;]*?)from\s+['"]([^'"]+)['"]/gms)) {
      if (/^type\s/.test(m[2].trim())) continue
      const next = resolveSpec(file, m[3])
      if (next) queue.push(next)
    }
    for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const next = resolveSpec(file, m[1])
      if (next) queue.push(next)
    }
  }
  return [...seen].filter((f) => !/\.test\.tsx?$/.test(f))
}

/** Sections named in string literals: ``t('nav.cases')``, ``labelKey: 'status.taslak'``, `` `apiErrors.${code}` ``. */
function sectionsUsed(src: string): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(/[`'"]([A-Za-z]+)\.(?:[A-Za-z0-9_]+|\$\{)/g)) out.add(m[1])
  return out
}

describe('Turkish core sections (#344)', () => {
  const sections = new Set(Object.keys(tr))
  const coreSet = new Set(core)

  it('names only sections that exist', () => {
    expect(core.filter((s) => !sections.has(s))).toEqual([])
  })

  it('cover every section the entry bundle uses', () => {
    const files = entryFiles()
    expect(files.length).toBeGreaterThan(20)
    const missing: string[] = []
    for (const file of files) {
      for (const s of sectionsUsed(readFileSync(file, 'utf8'))) {
        if (sections.has(s) && !coreSet.has(s)) missing.push(`${s} (${relative(root, file)})`)
      }
    }
    expect(missing).toEqual([])
  })

  it('keeps Turkish and English sections the same', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(tr).sort())
  })
})
