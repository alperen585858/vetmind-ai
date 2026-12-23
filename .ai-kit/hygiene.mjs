#!/usr/bin/env node
// What in this codebase is probably dead, doubled or forgotten? Finds, never changes.
//   node .ai-kit/hygiene.mjs              findings, the most certain first
//   node .ai-kit/hygiene.mjs --new        only what the last run did not have
//   node .ai-kit/hygiene.mjs --json
// It compares names, in any language. A name that is only built at run time looks unused, so every
// finding is a question to check, not an order to delete.
import { config, git, isCode, isMain, isPrivate, isTest, matches } from './lib.mjs'
import { tree } from './docs.mjs'
import { cli, load, options, save, shortId, today } from './state.mjs'

export const SOURCE = /\.([cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift|dart|scala|vue|svelte)$/
const KIT = ['.ai-kit/**', '.claude/**']
const SKIP = [...KIT, '**/{vendor,generated,third_party,node_modules,migrations,versions}/**', '**/*.min.*', '**/*.d.ts', '**/*{_pb2,.generated,.gen}.*']
/** Started by a tool or by its place, so nobody names them. */
const ENTRY = /(^|\/)(index|main|app|server|cli|mod|lib|__init__|__main__|conftest|setup|manage|wsgi|asgi|page|layout|route|loading|error|not-found|middleware|[\w.-]+\.config|[\w.-]+rc)\.\w+$|(^|\/)(pages|routes|commands|scripts|bin|api)\//
const MAGIC = new Set(['main', 'default', 'setup', 'teardown', 'handler', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'metadata', 'viewport', 'loader', 'action', 'config', 'up', 'down', 'upgrade', 'downgrade', 'revision', 'generateMetadata', 'generateStaticParams', 'getServerSideProps', 'getStaticProps', 'getStaticPaths', 'dynamic', 'revalidate', 'runtime', 'toString', 'init', 'Meta', 'Config'])
const DEFINITION = /^(export\s+)?(?:default\s+)?(?:pub\s+)?(?:async\s+)?(?:def|class|function\*?|const|let|type|interface|enum|struct|trait|func|fn)\s+([A-Za-z_$][\w$]*)/
const MARKER = /(#|\/\/|\/\*|\*|--|<!--)\s*(TODO|FIXME|HACK|XXX)\b[:(]?\s*(.*)/
const SKIPPED = /^\s*(?:(?:it|test|describe)\.(?:skip|todo|fixme)\(|x(?:it|describe)\(|@pytest\.mark\.skip\b|@unittest\.skip\b|t\.Skip\(|#\[ignore\]|@(?:Disabled|Ignore)\b)/
/** test('x', { skip: true }, ...): only the options of the call itself count, not its title or its body. */
function skippedByOption(line) {
  const call = /^\s*(?:await\s+)?(?:it|test|describe)\(/.exec(line)
  if (!call) return false
  const rest = line.slice(call[0].length).replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (s) => (s.length > 2 ? '"text"' : '""'))
  let open = ''
  let own = ''
  for (let i = 0; i < rest.length; i++) {
    if (')]}'.includes(rest[i])) {
      if (!open) break
      if (open === '{') own += ','
      open = open.slice(0, -1)
    } else if ('([{'.includes(rest[i])) open += rest[i] === '{' && !open && /(^|,)\s*$/.test(rest.slice(0, i)) ? '{' : '('
    else if (open === '{') own += rest[i]
  }
  return /(^|,)\s*skip\s*:\s*(true|"text")\s*(,|$)/.test(own)
}
/** A block comment ends at its own sign, a line comment with the line. */
function markerText(opener, text) {
  const end = opener === '<!--' ? text.indexOf('-->') : opener.endsWith('*') ? text.indexOf('*/') : -1
  return (end < 0 ? text : text.slice(0, end)).trim()
}
const WINDOW = 10
/** A decorator or attribute, also one over several lines, registers the definition somewhere. */
function registered(lines, i) {
  for (let n = i - 1; n >= 0 && i - n < 40 && lines[n].trim(); n--) {
    if (/^\s*(@|#\[)/.test(lines[n])) return true
    // Another statement at the left edge: what is above it belongs to that.
    if (/^[\w$]/.test(lines[n])) return false
  }
  return false
}
const ORDER = { high: 0, medium: 1, low: 2 }

export function hygiene(repo, { c = config(), age = () => null } = {}) {
  const out = []
  const add = (kind, confidence, path, line, what, evidence) => out.push({ id: shortId(`${kind}\0${path}\0${what}`), kind, confidence, path, line, what, evidence })
  const texts = repo.paths.filter((p) => !isPrivate(p, c) && !/(^|\/)([\w.-]*lock[\w.-]*|go\.sum)$/.test(p)).map((path) => [path, repo.text(path)]).filter(([, t]) => t.length < 500_000 && !t.includes('\0'))
  const source = texts.filter(([p]) => SOURCE.test(p) && isCode(p, c) && !matches(p, SKIP) && !matches(p, c.hygiene.ignore))
  const product = source.filter(([p]) => !isTest(p, c))

  // Prose and the kit's own files use ordinary words; they do not keep code alive.
  // Where every word stands: word -> {count, files}. One pass, and all the questions below are lookups.
  const words = new Map()
  for (const [path, text] of texts) if (!/\.(md|txt|rst)$/.test(path) && !matches(path, KIT)) for (const [w] of text.matchAll(/[A-Za-z_$][\w$-]*/g)) for (const part of w.includes('-') ? [w, ...w.split('-')] : [w]) {
    const seen = words.get(part) ?? words.set(part, { count: 0, files: new Set() }).get(part)
    seen.count++; seen.files.add(path)
  }
  const usedBy = (word, path) => [...(words.get(word)?.files ?? [])].filter((f) => f !== path)

  const unusedFiles = new Set()
  for (const [path] of product) {
    if (ENTRY.test(path)) continue
    const stem = path.split('/').pop().replace(/\.\w+$/, '')
    const users = [...new Set(stem.split('.').length > 1 ? [...usedBy(stem.split('.')[0], path)] : usedBy(stem, path))]
    if (!users.length) { unusedFiles.add(path); add('unused file', 'medium', path, 1, `nothing names ${stem}`, 'no other file contains the name') }
    else if (users.every((f) => isTest(f, c))) add('only tests use it', 'medium', path, 1, `only tests name ${stem}`, users.slice(0, 3).join(', '))
  }
  for (const [path, text] of product) {
    if (unusedFiles.has(path)) continue
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      const m = DEFINITION.exec(line)
      if (m && m[2].length > 2 && !MAGIC.has(m[2]) && !/^_/.test(m[2]) && !registered(lines, i)) {
        const seen = words.get(m[2])
        if (seen.count === 1) add('unused definition', 'high', path, i + 1, `${m[2]} is defined and never named again`, line.trim().slice(0, 100))
        else if (seen.files.size > 1 && usedBy(m[2], path).every((f) => isTest(f, c)) && (text.match(new RegExp(`(?<![\\w$])${m[2].replaceAll('$', '\\$')}(?![\\w$])`, 'g')) ?? []).length === 1) add('only tests use it', 'medium', path, i + 1, `only tests use ${m[2]}`, usedBy(m[2], path).slice(0, 3).join(', '))
      }
      const todo = MARKER.exec(line)
      if (todo) add('marker', 'low', path, i + 1, `${todo[2]}: ${markerText(todo[1], todo[3]).slice(0, 120) || '(no text)'}`, '')
    })
    if (lines.length > c.hygiene.largeFile) add('large file', 'low', path, 1, 'is hard to read and to change safely', `${lines.length} lines`)
  }
  for (const [path, text] of source.filter(([p]) => isTest(p, c))) text.split('\n').forEach((line, i) => { if (SKIPPED.test(line) || skippedByOption(line)) add('skipped test', 'high', path, i + 1, line.trim().slice(0, 100), 'a test that does not run protects nothing') })

  for (const [path, text] of texts.filter(([p]) => /(^|\/)package\.json$/.test(p) && !matches(p, SKIP))) {
    let pkg
    try { pkg = JSON.parse(text) } catch { continue }
    const scripts = JSON.stringify(pkg.scripts ?? {})
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      const bin = name.split('/').pop()
      if (!name.startsWith('@types/') && !scripts.includes(bin) && !texts.some(([p, t]) => p !== path && !/\.md$/.test(p) && t.includes(name))) add('unused dependency', 'medium', path, text.split('\n').findIndex((l) => l.includes(`"${name}"`)) + 1, `nothing imports ${name}`, 'plugins can be loaded without being named')
    }
  }

  // Blocks that stand in two places. Overlapping windows are joined into one finding.
  const first = new Map()
  const pairs = new Map()
  for (const [path, text] of product) {
    const lines = text.split('\n').map((l, i) => [l.trim(), i + 1]).filter(([l]) => l.length > 3 && !/^(import|from|#|\/\/|\*|\/\*|export \*)/.test(l))
    for (let i = 0; i + WINDOW <= lines.length; i++) {
      const part = lines.slice(i, i + WINDOW)
      const key = part.map(([l]) => l).join('\n')
      const at = first.get(key)
      if (!at) { first.set(key, { path, line: part[0][1], i }); continue }
      if (at.path === path && i - at.i < WINDOW) continue
      const pair = `${at.path}\0${path}`
      const known = pairs.get(pair) ?? pairs.set(pair, { at, path, line: part[0][1], size: WINDOW - 1 }).get(pair)
      known.size++
    }
  }
  for (const { at, path, line, size } of pairs.values()) add('duplicate', 'high', path, line, `repeats ${at.path}:${at.line}`, `about ${size} equal lines`)

  // Age is asked only for what is shown, because blame is slow.
  for (const f of out.filter((x) => x.kind === 'marker').slice(0, 30)) { const days = age(f.path, f.line); if (days !== null) { f.evidence = `${days} days old`; if (days > 180) f.confidence = 'medium' } }
  return out.sort((a, b) => ORDER[a.confidence] - ORDER[b.confidence] || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.path < b.path ? -1 : 1))
}
export function lineAge(path, line) {
  const at = git(['blame', '--porcelain', '-L', `${line},${line}`, '--', path], { allowFail: true }).match(/^author-time (\d+)$/m)?.[1]
  return at ? Math.floor((Date.now() / 1000 - Number(at)) / 86400) : null
}
export const showFindings = (list, limit = 25) => [...list.slice(0, limit).map((f) => `${f.id}  ${f.confidence.padEnd(6)} ${f.kind}: ${f.path}:${f.line}  ${f.what}${f.evidence ? `  [${f.evidence}]` : ''}`), ...(list.length > limit ? [`... ${list.length - limit} more: --json has all of them`] : [])].join('\n')

if (isMain(import.meta.url)) cli((argv) => {
  const o = options(argv, { flags: ['new', 'json'] })
  const all = hygiene(tree(), { age: lineAge })
  const last = load('hygiene', { at: null, ids: [] })
  const fresh = all.filter((f) => !last.ids.includes(f.id))
  save('hygiene', { at: today(), ids: all.map((f) => f.id) })
  const list = o.new ? fresh : all
  if (o.json) return JSON.stringify(list, null, 1)
  const gone = last.ids.filter((id) => !all.some((f) => f.id === id)).length
  return `${all.length} finding(s)${last.at ? `; since ${last.at}: ${fresh.length} new, ${gone} gone` : ''}${list.length ? `\n${showFindings(list)}` : ''}`
})
