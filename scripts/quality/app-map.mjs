#!/usr/bin/env node
// Keeps e2e/app-map.json true: every route and every browser test must be in it.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT } from './lib.mjs'

export const loadMap = (root = ROOT) => JSON.parse(readFileSync(join(root, 'e2e/app-map.json'), 'utf8')).areas

export function routesIn(source) {
  return [...source.matchAll(/dualRoutes\(\s*'([^']+)'|<Route[^>]*\spath="([^"*]+)"/g)].map((m) => m[1] || m[2])
}
export function problems(root = ROOT) {
  const areas = Object.values(loadMap(root))
  const mapped = new Set(areas.flatMap((a) => a.routes))
  const specs = new Set(areas.flatMap((a) => [...a.specs, ...(a.protected || [])]))
  const out = []
  const real = new Set()
  for (const feature of readdirSync(join(root, 'src/features'))) {
    const path = join(root, 'src/features', feature, 'routes.tsx')
    if (existsSync(path)) routesIn(readFileSync(path, 'utf8')).forEach((r) => real.add(r))
  }
  for (const r of real) if (!mapped.has(r)) out.push(`route "${r}" is not in e2e/app-map.json`)
  for (const r of mapped) if (!real.has(r)) out.push(`e2e/app-map.json lists "${r}", which no routes.tsx defines`)
  for (const s of readdirSync(join(root, 'e2e')).filter((f) => f.endsWith('.spec.ts'))) if (!specs.has(`e2e/${s}`)) out.push(`e2e/${s} belongs to no area`)
  for (const s of specs) if (!existsSync(join(root, s))) out.push(`${s} does not exist`)
  return out
}
/** Browser tests for a set of changed paths. */
export function specsFor(paths, areas = loadMap()) {
  const specs = new Set(paths.filter((p) => /^e2e\/[^/]+\.spec\.ts$/.test(p) && !p.includes('protected')))
  const protectedSpecs = new Set(paths.filter((p) => /^e2e\/[^/]*protected\.spec\.ts$/.test(p)))
  let mobile = false
  for (const area of Object.values(areas)) {
    if (!paths.some((p) => !/\.test\.tsx?$/.test(p) && area.paths.some((prefix) => p.startsWith(prefix)))) continue
    area.specs.forEach((s) => specs.add(s))
    area.protected?.forEach((s) => protectedSpecs.add(s))
    mobile ||= !!area.mobile
  }
  return { specs: [...specs].sort(), protectedSpecs: [...protectedSpecs].sort(), mobile }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const found = problems()
  found.forEach((p) => console.error(p))
  if (!found.length) console.log('app map: ok')
  process.exit(found.length ? 1 : 0)
}
