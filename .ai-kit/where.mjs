#!/usr/bin/env node
// Where is it? File and line for a term, so nobody has to open a large file to find one thing.
//   node .ai-kit/where.mjs createOrder          definition
//   node .ai-kit/where.mjs /orders/{id}         endpoint
//   node .ai-kit/where.mjs "Place your order"   screen text, with the code that shows it
//   node .ai-kit/where.mjs src/orders.py       what is in a file, with line ranges
//   node .ai-kit/where.mjs DATABASE_URL         anything else: the lines that mention it
import { config, isCode, isMain, isPrivate, isTest, matches } from './lib.mjs'
import { answers, knownText } from './context.mjs'
import { isLivingDoc, tree } from './docs.mjs'

const LIMIT = 8
const KIT = ['.ai-kit/**', '.claude/**']
const SOURCE = /\.([cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift|dart|scala|ex|vue|svelte|sh|sql|ya?ml|toml)$/
const DEFINES = '(?:def|class|function\\*?|const|let|var|type|interface|enum|struct|trait|func|fn|impl|module|object|record|protocol)'
const MODIFIERS = '(?:(?:export|default|public|private|protected|internal|static|final|abstract|async|pub(?:\\([a-z]+\\))?|data|sealed|override|declare)\\s+)*'
/** Express, Fastify, Hono, FastAPI, Flask: a method call on a router with the path first. */
const ROUTE = /(?:^|[\s@])(\w*(?:router|app|server|api|bp|blueprint)\w*)\.(get|post|put|patch|delete|route)\(\s*(["'`])([^"'`]*)\3/gi
const flat = (value, key = '') => (typeof value === 'string' ? [[key, value]] : Object.entries(value ?? {}).flatMap(([k, v]) => flat(v, key ? `${key}.${k}` : k)))

/** "a.b.c" -> line, for a translation file with one entry per line. The same text can stand under many keys. */
export function keyLines(json) {
  const out = new Map()
  const path = []
  json.split('\n').forEach((line, i) => {
    const m = line.match(/^\s*"((?:[^"\\]|\\.)+)":\s*(\{\s*$)?/)
    let key = m?.[1]
    try { if (m) key = JSON.parse(`"${m[1]}"`) } catch { /* as it is written */ }
    if (m) { path.push(key); out.set(path.join('.'), i + 1); if (!m[2]) path.pop() } else if (/^\s*\}/.test(line)) path.pop()
  })
  return out
}
/** Sections of a document that contain the term: [{title, from, to, hits}]. */
export function sections(text, has) {
  const lines = text.split('\n')
  const out = []
  let code = null
  let current = { title: '(top)', from: 1, hits: 0 }
  lines.forEach((line, i) => {
    const marker = line.match(/^\s*(```|~~~)/)?.[1]
    if (marker && (!code || code === marker)) code = code ? null : marker
    if (!code && /^#{1,4} /.test(line)) { out.push({ ...current, to: i }); current = { title: line.replace(/^#+ /, ''), from: i + 1, hits: 0 } }
    if (has(line)) current.hits++
  })
  out.push({ ...current, to: lines.length })
  return out.filter((s) => s.hits)
}
export function where(term, repo, c = config()) {
  // Parameter names differ between documents and code: {id}, :id and {order_id} are the same place.
  const plain = (s) => s.toLocaleLowerCase(c.where.locale).replace(/\{[^}]*\}|(?<=\/):\w+|<[^>]*>/g, '{}')
  const needle = plain(term.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/, ''))
  const has = (s) => plain(s).includes(needle)
  const found = {}
  const add = (kind, path, line, text) => (found[kind] ??= []).push(`${path}${line ? `:${line}` : ''}${text ? `  ${text.trim().slice(0, 130)}` : ''}`)
  const readable = repo.paths.filter((p) => !isPrivate(p, c))
  const code = readable.filter((p) => SOURCE.test(p) && isCode(p, c) && !isTest(p, c) && !c.where.text.includes(p) && !matches(p, KIT))
  for (const path of readable) if (term.length > 3 && !/\s/.test(term) && has(path.split('/').pop())) add('file', path)

  if (term.includes('/')) for (const path of code) {
    const text = repo.text(path)
    for (const m of text.matchAll(ROUTE)) if (has(m[4]) || (needle.length > 3 && m[4].length > 1 && needle.endsWith(plain(m[4])))) add('endpoint', path, text.slice(0, m.index).split('\n').length + (m[0].startsWith('\n') ? 1 : 0), `${m[2].toUpperCase()} ${m[4]}`)
  }
  const keys = new Set()
  for (const path of readable.filter((p) => c.where.text.includes(p))) {
    const lines = keyLines(repo.text(path))
    for (const [key, value] of flat(JSON.parse(repo.text(path) || '{}'))) if (has(value) || key.toLowerCase() === term.toLowerCase()) {
      if (keys.size < LIMIT || keys.has(key)) keys.add(key)
      add('text', path, lines.get(key) ?? 0, `${key} = ${value}`)
    }
  }
  const word = /^[\w$]+$/.test(term) ? new RegExp(`^\\s*${MODIFIERS}${DEFINES}\\s+(?:\\([^)]*\\)\\s*)?[\\w$]*${term.replaceAll('$', '\\$')}[\\w$]*`, 'i') : null
  const mentions = []
  for (const path of code) repo.text(path).split('\n').forEach((line, i) => {
    if (word?.test(line)) add('definition', path, i + 1, line)
    else if (has(line)) mentions.push([path, i + 1, line])
    for (const key of keys) if (new RegExp(`(["'\`])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1`).test(line)) add('text used in', path, i + 1, key)
  })
  // Mentions are noise next to a real answer, and the only answer without one.
  if (!found.definition && !found.endpoint && !found.text) for (const m of mentions) add('mentioned', ...m)
  for (const path of readable.filter((p) => /(^|\/)\.env\.(example|sample|template)$/.test(p))) repo.text(path).split('\n').forEach((line, i) => { if (has(line)) add('setting', path, i + 1, line) })
  const docs = readable.filter((p) => isLivingDoc(p, c) && !matches(p, KIT)).flatMap((path) => sections(repo.text(path), has).map((s) => ({ path, ...s }))).sort((a, b) => b.hits - a.hits)
  for (const s of docs) add('document', s.path, `${s.from}-${s.to}`, s.title)
  return found
}
const SCRIPT_PART = /^(?:export )?(?:default )?(?:async )?(?:function\*?|class|const|let|type|interface|enum) [\w$]+|^ {2}(?:const|function) \w+(?= = (?:use\w+|async )?\(| = use(?:Callback|Memo)|\()/
const PART = new RegExp(`^(?: {2}| {4}|\\t)?${MODIFIERS}(?:def|class|fun|func|fn|function|struct|enum|trait|impl|interface|type|module|object)\\b\\s*[\\w$(<]`)
/** The first of the decorators directly above a definition in Python, or the definition itself. */
const decorated = (lines, i) => { while (/^\s*@\w/.test(lines[i - 1] ?? '')) i--; return i }
/** What is in a file, with line ranges, so that only the part that matters is read. */
export function outline(path, text) {
  const lines = text.split('\n')
  const pattern = /\.([cm]?[jt]sx?|vue|svelte)$/.test(path) ? SCRIPT_PART : PART
  const starts = path.endsWith('.md') ? sections(text, () => true).map((s) => [s.from - 1, s.title])
    : SOURCE.test(path) ? lines.flatMap((l, i) => (pattern.test(l) ? [[path.endsWith('.py') ? decorated(lines, i) : i, l.slice(0, 110).trimEnd()]] : [])) : []
  return [`${path}: ${lines.length} lines, ${text.length} characters`, ...starts.map(([i, name], n) => `  ${i + 1}-${starts[n + 1]?.[0] ?? lines.length}  ${name}`)].join('\n')
}
export function report(term, repo, c = config()) {
  const path = term.replace(/^\.\//, '')
  if (repo.paths.includes(path) && !isPrivate(path, c)) return outline(path, repo.text(path))
  const out = []
  for (const [kind, list] of Object.entries(where(term, repo, c))) {
    out.push(`${kind}:`, ...list.slice(0, LIMIT).map((l) => `  ${l}`))
    if (list.length > LIMIT) out.push(`  ... ${list.length - LIMIT} more; use a longer term`)
  }
  return out.length ? out.join('\n') : `nothing named "${term}"; try a shorter term or git grep`
}
if (isMain(import.meta.url)) {
  const term = process.argv.slice(2).join(' ').trim()
  if (term.length < 3) { console.error('usage: node .ai-kit/where.mjs <name | endpoint | setting | screen text | file path>'); process.exit(2) }
  console.log([report(term, tree()), knownText(answers(undefined, term).filter((a) => a.state !== 'outdated').slice(0, 2))].filter(Boolean).join('\n'))
}
