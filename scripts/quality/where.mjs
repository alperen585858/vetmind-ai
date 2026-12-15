#!/usr/bin/env node
// Where is it? File and line for a term, so nobody has to open a 100 KB file to find one thing.
//   npm run -s where -- /cases/{id}/review    endpoint       npm run -s where -- VETMIND_JWT      setting
//   npm run -s where -- src/a/B.tsx            what is in a file, with line ranges
//   npm run -s where -- "Gelen Tetkikler"     screen text    npm run -s where -- assertCaseAccess  definition
import { ROOT, isMain, isTest } from './lib.mjs'
import { loadMap, routesIn } from './app-map.mjs'
import { endpoints, isLivingDoc, tree } from './docs.mjs'

const LIMIT = 8
const flat = (value, key = '') => (typeof value === 'string' ? [[key, value]] : Object.entries(value ?? {}).flatMap(([k, v]) => flat(v, key ? `${key}.${k}` : k)))
/** "a.b.c" -> line, for a translation file with one entry per line. The same text can stand under many keys. */
export function keyLines(json) {
  const out = new Map()
  const path = []
  json.split('\n').forEach((line, i) => {
    const m = line.match(/^\s*"((?:[^"\\]|\\.)+)":\s*(\{\s*$)?/)
    if (m) { path.push(m[1]); out.set(path.join('.'), i + 1); if (!m[2]) path.pop() } else if (/^\s*\}/.test(line)) path.pop()
  })
  return out
}
/** Sections of a document that contain the term: [{title, from, to, hits}]. */
export function sections(text, has) {
  const lines = text.split('\n')
  const out = []
  let code = false
  let current = { title: '(top)', from: 1, hits: 0 }
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) code = !code
    if (!code && /^#{1,4} /.test(line)) { out.push({ ...current, to: i }); current = { title: line.replace(/^#+ /, ''), from: i + 1, hits: 0 } }
    if (has(line)) current.hits++
  })
  out.push({ ...current, to: lines.length })
  return out.filter((s) => s.hits)
}
export function where(term, repo) {
  // Parameter names differ between documents and code: {id} and {case_id} are the same place.
  const plain = (s) => s.toLocaleLowerCase('tr').replace(/\{[^}]*\}/g, '{}')
  const needle = plain(term.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/, ''))
  const has = (s) => plain(s).includes(needle)
  const found = {}
  const files = new Set()
  const add = (kind, path, line, text) => {
    (found[kind] ??= []).push(`${path}${line ? `:${line}` : ''}${text ? `  ${text.trim().slice(0, 130)}` : ''}`)
    if (/^(src|backend\/app)\//.test(path) && !/\/i18n\//.test(path)) files.add(path)
  }
  const code = repo.paths.filter((p) => /^(src\/.*\.tsx?|backend\/app\/.*\.py)$/.test(p) && !isTest(p))

  if (term.includes('/')) for (const [route, { at }] of endpoints(repo)) if (has(route)) add('endpoint', ...at.split(':'), route)
  for (const path of code.filter((p) => p.endsWith('/routes.tsx'))) for (const r of routesIn(repo.text(path))) if (has(`/${r.replace(/^\//, '')}`) && needle.length > 2) add('page', path, repo.text(path).split('\n').findIndex((l) => l.includes(`'${r}'`)) + 1, `/${r.replace(/^\//, '')}`)

  const keys = new Set()
  for (const path of ['src/i18n/tr.json', 'src/i18n/en.json']) {
    const lines = keyLines(repo.text(path))
    for (const [key, value] of flat(JSON.parse(repo.text(path) || '{}'))) if (has(value) || key.toLowerCase() === term.toLowerCase()) { if (keys.size < LIMIT || keys.has(key)) keys.add(key)
      add('text', path, lines.get(key) ?? 0, `${key} = ${value}`)
    }
  }
  const setting = /^(VETMIND|VITE)_/i.test(term)
  const word = /^[\w$]+$/.test(term) ? new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|class|function|const|type|interface|enum)\\s+\\w*${term}\\w*`, 'i') : null
  for (const path of code) {
    repo.text(path).split('\n').forEach((line, i) => {
      if (setting ? has(line) : word?.test(line)) add(setting ? 'setting' : 'definition', path, i + 1, line)
      for (const key of keys) if (line.includes(`'${key}'`)) add('text used in', path, i + 1, key)
    })
  }
  if (setting) repo.text('backend/.env.example').split('\n').forEach((line, i) => { if (has(line)) add('setting', 'backend/.env.example', i + 1, line) })
  const docs = repo.paths.filter(isLivingDoc).flatMap((path) => sections(repo.text(path), has).map((s) => ({ path, ...s }))).sort((a, b) => b.hits - a.hits)
  for (const s of docs) add('document', s.path, `${s.from}-${s.to}`, s.title)
  return { found, files: [...files] }
}
/** What is in a file, with line ranges, so that only the part that matters is read. */
export function outline(path, text) {
  const lines = text.split('\n')
  const starts = path.endsWith('.md')
    ? sections(text, () => true).map((s) => [s.from - 1, s.title])
    : lines.flatMap((l, i) => {
      const name = path.endsWith('.py')
        ? l.match(/^(?: {4})?(?:async )?(?:def|class) \w+/) : l.match(/^(?:export )?(?:default )?(?:async )?(?:function|class|const|type|interface|enum) [\w$]+|^ {2}(?:const|function) \w+(?= = (?:use\w+|async )?\(| = use(?:Callback|Memo)|\()/)
      return name ? [[i, l.slice(0, 110).trimEnd()]] : []
    })
  return [`${path}: ${lines.length} lines, ${text.length} characters`, ...starts.map(([i, name], n) => `  ${i + 1}-${starts[n + 1]?.[0] ?? lines.length}  ${name}`)].join('\n')
}
export function report(term, repo, areas = loadMap()) {
  if (repo.paths.includes(term)) return outline(term, repo.text(term))
  const { found, files } = where(term, repo)
  const out = []
  for (const [kind, list] of Object.entries(found)) {
    out.push(`${kind}:`, ...list.slice(0, LIMIT).map((l) => `  ${l}`))
    if (list.length > LIMIT) out.push(`  ... ${list.length - LIMIT} more; use a longer term`)
  }
  const tests = Object.entries(areas).filter(([, a]) => files.slice(0, 20).some((f) => a.paths.some((p) => f.startsWith(p))))
  if (tests.length && tests.length <= 3) out.push('browser tests:', ...tests.map(([name, a]) => `  ${name}: ${[...a.specs, ...(a.protected ?? [])].join(', ')}`))
  return out.length ? out.join('\n') : `nothing named "${term}"; try a shorter term or grep`
}
if (isMain(import.meta.url)) {
  const term = process.argv.slice(2).join(' ').trim()
  if (term.length < 3) { console.error('usage: npm run -s where -- <endpoint | setting | page | screen text | name | file path>'); process.exit(2) }
  console.log(report(term, tree(ROOT)))
}
