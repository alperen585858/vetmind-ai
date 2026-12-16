#!/usr/bin/env node
// Keeps the documentation true, and makes every change say what it means for the documentation.
//   node scripts/quality/docs.mjs [--base origin/main]
// wrong:    a document and the code disagree, or something new is undocumented.
// decide:   a documented contract changed. Update one of the named documents, or write
//           "Docs-impact: none - <why>" in a commit message.
// Refactoring that changes no contract is not mentioned. This script never edits a document.
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { ROOT, changedFiles, git, isMain, isTest, mergeBase } from './lib.mjs'
import { routesIn } from './app-map.mjs'
import { parseDiff } from './integrity.mjs'

/** Written at one moment and not kept current (history, plans, research, results), or generated. */
const RECORDS = /^(CHANGELOG|AUTONOMOUS_PROGRESS)\.md$|^docs\/(arsiv|qa|decisions)\/|^docs\/(ENGINEERING_INITIATIVES|ENGINEERING_STATUS|MASTER_ROADMAP|TECHNICAL_DEBT|HEDEF_MIMARI_GAP_ISSUE_LISTESI|ACIK_KAYNAK_ARASTIRMA)\.md$|^docs\/AI_MIMARISI\.md$|^docs\/engineering\/LESSONS\.md$|^backend\/eval\/results\/|^evaluation\/CONTRIBUTION_REPORT\.md$|^\.github\//
export const isLivingDoc = (path) => /\.md$/.test(path) && !RECORDS.test(path)
const SETUP = ['README.md', 'backend/README.md', 'backend/.env.example', 'docs/OPERASYON_RUNBOOK.md']
const SYSTEM = 'docs/engineering/SYSTEM.md'
const MAPS = ['docs/ARCHITECTURE_MAP.md', 'docs/modularization.md']

/** The repository as it is now, or as it was: {paths, text(path)}. */
export function tree(cwd = ROOT, files = null, base = null) {
  const now = git(['ls-files', '-co', '--exclude-standard', '-z'], { cwd }).split('\0').filter((p) => p && existsSync(join(cwd, p)))
  const cache = new Map()
  const read = (path) => {
    if (!cache.has(path)) cache.set(path, existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), 'utf8').replace(/\r\n/g, '\n') : '')
    return cache.get(path)
  }
  if (!files) return { paths: now, text: read }
  // The old tree is the new one with only the changed files taken back.
  const changed = new Map(files.map((f) => [f.path, f]))
  const paths = [...now.filter((p) => changed.get(p)?.status !== 'A'), ...files.filter((f) => f.status === 'D').map((f) => f.path)]
  return { paths, text: (path) => {
    if (!changed.has(path)) return read(path)
    if (!cache.has(`old ${path}`)) cache.set(`old ${path}`, changed.get(path).status === 'A' ? '' : git(['show', `${base}:${path}`], { cwd }))
    return cache.get(`old ${path}`)
  } }
}

// ---------------------------------------------------------------- what the code offers

/** Text from an opening bracket to its partner. Skips strings and comments. */
function bracket(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '"' || c === "'") {
      const quote = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c
      i += quote.length
      while (i < text.length && !text.startsWith(quote, i)) i += text[i] === '\\' ? 2 : 1
      i += quote.length - 1
      continue
    }
    if ('([{'.includes(c)) depth++
    if (')]}'.includes(c) && --depth === 0) return text.slice(start, i + 1)
  }
  return text.slice(start)
}
const squeeze = (text) => text.replace(/#[^\n]*/g, '').replace(/\s+/g, ' ').replace(/,? ([)\]}])/g, '$1').replace(/([([{]) /g, '$1').trim()
const shape = (path) => path.replace(/\{[^}]*\}/g, '{}').replace(/\/$/, '')

/** "POST /api/v1/cases/{}/analyze" -> {at, contract, request, response} for every FastAPI route. */
export function endpoints({ paths, text }) {
  const found = new Map()
  for (const file of paths.filter((p) => /^backend\/app\/(api\/.*|main)\.py$/.test(p))) {
    const source = text(file)
    const prefixes = Object.fromEntries([...source.matchAll(/^(\w+)\s*=\s*APIRouter\(/gm)].map((m) => [m[1], bracket(source, m.index + m[0].length - 1).match(/prefix="([^"]*)"/)?.[1] ?? '']))
    for (const m of source.matchAll(/^ *@(\w+)\.(get|post|put|patch|delete)\(/gm)) {
      const args = bracket(source, m.index + m[0].length - 1)
      const path = args.match(/^\(\s*"([^"]*)"/)?.[1]
      if (path === undefined) continue
      const rest = source.slice(m.index + m[0].length - 1 + args.length)
      const def = rest.match(/\bdef \w+\(/)
      const signature = bracket(rest, def.index + def[0].length - 1)
      const returns = rest.slice(def.index + def[0].length - 1 + signature.length).match(/^\s*->\s*([^\n]+):/)?.[1] ?? ''
      // Who injects the service is our business, not the caller's. Who may call it is not.
      const inputs = squeeze(signature).replace(/\w+: [^,()]+ = Depends\(get_\w+\)(, )?|\w+: (Request|Response|BackgroundTasks)(, )?/g, '').replace(/, \)$/, ')')
      const status = args.match(/status_code=([\w.]+)/)?.[1] ?? ''
      found.set(`${m[2].toUpperCase()} ${shape((prefixes[m[1]] ?? '') + path)}`, {
        at: `${file}:${source.slice(0, m.index).split('\n').length}`, contract: `${inputs} ${status}`, request: inputs, response: `${args.match(/response_model=([\w[\], |]+)/)?.[1] ?? ''} ${returns}`,
      })
    }
  }
  return found
}
/** Class name -> {field: type} of every annotated class in the backend. */
function models({ paths, text }) {
  const out = new Map()
  for (const file of paths.filter((p) => /^backend\/app\/.*\.py$/.test(p))) {
    for (const m of text(file).matchAll(/^class (\w+)(?:\([^)]*\))?:\n((?:(?:[ \t]+[^\n]*)?\n)*)/gm)) {
      const fields = Object.fromEntries([...m[2].matchAll(/^ {4}(\w+): ([^\n#]+)/gm)].map((f) => [f[1], squeeze(f[2])]))
      if (Object.keys(fields).length) out.set(m[1], fields)
    }
  }
  return out
}
/** "Model.field" -> type for everything a signature reaches. */
function fieldsOf(signature, known, seen = new Set()) {
  const out = {}
  for (const [name] of signature.matchAll(/\b[A-Z]\w+\b/g)) {
    if (seen.has(name) || !known.has(name)) continue
    seen.add(name)
    for (const [field, type] of Object.entries(known.get(name))) {
      out[`${name}.${field}`] = type
      Object.assign(out, fieldsOf(type, known, seen))
    }
  }
  return out
}
/** Setting -> its literal default in the code (undefined when computed). Tools, tests and compose files count as readers. */
export function settings({ paths, text }) {
  const out = new Map()
  const product = new Set()
  for (const file of paths.filter((p) => /^(backend\/(app|scripts|migrations|tests)\/.*\.py|scripts\/.*|src\/.*\.tsx?|(backend\/)?(docker-compose[\w.]*\.yml|Dockerfile)|docker\/.*|playwright\.config\.ts|vite\.config\.ts|\.github\/workflows\/.*)$/.test(p))) {
    const source = text(file)
    for (const [name] of source.matchAll(/\b(VETMIND|VITE)_[A-Z0-9]+(_[A-Z0-9]+)*\b/g)) {
      if (!out.has(name)) out.set(name, undefined)
      if (/^(backend\/app|src)\//.test(file) && !isTest(file)) product.add(name)
    }
    if (file.startsWith('backend/app/')) for (const m of source.matchAll(/\(\s*"(VETMIND_[A-Z0-9_]+)"\s*,\s*("[^"]*"|-?[\d.]+|True|False|str\([\d* ]+\))\s*[,)]/g)) {
      const sum = m[2].match(/^str\((.*)\)$/)?.[1]
      out.set(m[1], sum ? String(sum.split('*').reduce((a, b) => a * Number(b), 1)) : m[2].replaceAll('"', ''))
    }
  }
  return { known: out, product }
}
const pages = ({ paths, text }) => paths.filter((p) => /^src\/features\/[^/]+\/routes\.tsx$/.test(p)).flatMap((p) => routesIn(text(p))).map((r) => `/${r.replace(/^\//, '')}`)
const modules = ({ paths }) => [...new Set(paths.map((p) => p.match(/^(src\/features|backend\/app)\/([^/]+)\/[^/]/)?.slice(1).join('/')).filter((p) => p && !/__pycache__|assets$/.test(p)))]
const services = ({ paths, text }) => paths.filter((p) => /^(backend\/)?docker-compose[\w.]*\.yml$/.test(p)).flatMap((p) => {
  const body = text(p).split(/^services:\s*$/m)[1]?.split(/^\w/m)[0] ?? ''
  return [...body.matchAll(/^ {2}([\w-]+):\s*$|^\s+- "?((?:[\d.]+:)?\d+:\d+)"?\s*$/gm)].map((m) => `${p}: ${m[1] ?? m[2]}`)
})

// ---------------------------------------------------------------- what the documents say

/** Every endpoint a document names: "GET /x", and table rows with the method in its own cell. */
export function endpointsNamed(doc) {
  const out = []
  doc.split('\n').forEach((line, i) => {
    const clean = line.replaceAll('\\|', '¦')
    const add = (method, path) => out.push({ method, path: shape(path.replace(/[?#].*$/, '').replace(/[.,;:]+$/, '')), line: i + 1 })
    for (const m of clean.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[\w/{}¦.-]+)/g)) add(m[1], m[2])
    const row = clean.match(/^\|\s*((?:GET|POST|PUT|PATCH|DELETE)(?:\s*[/,]\s*(?:GET|POST|PUT|PATCH|DELETE))*)\s*\|([^|]*)\|/)
    if (!row) return
    const named = [...row[2].matchAll(/`([^`]+)`/g)].map((m) => m[1].split(/\s/)[0]).filter((p) => p.startsWith('/'))
    for (const method of row[1].split(/\s*[/,]\s*/)) {
      // `/auth/mfa/setup` · `/enable` means /auth/mfa/enable
      named.forEach((path, n) => add(method, n && path.split('/').length === 2 ? named[0].replace(/\/[^/]*$/, path) : path))
    }
  })
  return out
}
/** Characters. Beside the size: instructions get lost in a long file. */
const ALWAYS_LOADED = 4500
export function globPattern(glob) {
  const source = glob.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\{([^}]*)\}/g, (_, list) => `(${list.split(',').join('|')})`)
    .replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m])
  return new RegExp(`^${source}$`)
}
/** Documents may leave out /api/v1 or the resource in front: compare by ending. */
const names = (route, { method, path }) => {
  const at = route.indexOf(' ')
  const full = route.slice(at + 1)
  return route.slice(0, at) === method && (full === path || full.endsWith(path))
}
const VERSIONED = { React: 'react', 'React Router': 'react-router-dom', Vite: 'vite', TypeScript: 'typescript', Tailwind: 'tailwindcss' }
const GONE = /\bremoved\b|\bdo not add\b|kaldırıl/i
const PATH = /^(src|backend|docs|scripts|e2e|ml|evaluation|knowledge_base|docker|public|\.github|\.claude|\.githooks)\/[\w@./*-]+$|^[\w@.-]+(\/[\w@.-]+)+\.(py|tsx?|mjs|sh|yml|md)$/
const same = (a, b) => {
  const plain = (v) => ({ true: '1', on: '1', false: '0', off: '0', '—': '', '-': '' })[String(v).toLowerCase()] ?? String(v).toLowerCase().replace(/\.0+$/, '')
  return plain(a) === plain(b)
}

/** Statements in living documents that the code contradicts, and things the documents must name. */
export function wrong(now, ignored = () => false) {
  const out = []
  const docs = now.paths.filter(isLivingDoc)
  const routes = [...endpoints(now).keys()]
  const { known, product } = settings(now)
  const pkg = JSON.parse(now.text('package.json') || '{}')
  const versions = { ...pkg.dependencies, ...pkg.devDependencies }
  const files = new Set(now.paths)
  const exists = (path) => files.has(path) || now.paths.some((p) => p.startsWith(`${path.replace(/\/$/, '')}/`))
    || (path.includes('*') && now.paths.some((p) => new RegExp(`^${path.split('**').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*')).join('.*')}`).test(p)))
  // Documents shorten paths: `llm/factory.py` is backend/app/llm/factory.py.
  const found = (doc, path) => ['', 'backend/', `${posix.dirname(doc)}/`].some((from) => exists(posix.normalize(from + path))) || now.paths.some((p) => p.endsWith(`/${path.replace(/^(\.\.?\/)+/, '')}`))
  const missing = []
  const defaults = new Map()
  for (const doc of [...docs, 'backend/.env.example'].filter((p) => files.has(p))) {
    const text = now.text(doc)
    const at = (index) => `${doc}:${text.slice(0, index).split('\n').length}`
    for (const { method, path, line } of endpointsNamed(text)) if (!routes.some((r) => names(r, { method, path }))) out.push(`${doc}:${line}: no endpoint ${method} ${path} in backend/app/api`)
    for (const m of text.matchAll(/\b(VETMIND|VITE)_[A-Z0-9]+(_[A-Z0-9]+)*\b(?![_*])/g)) if (!known.has(m[0])) out.push(`${at(m.index)}: nothing reads the setting ${m[0]}`)
    for (const m of text.matchAll(/\bnpm run (?:-s )?(\w[\w:-]*)/g)) if (!pkg.scripts?.[m[1]]) out.push(`${at(m.index)}: package.json has no script "${m[1]}"`)
    for (const m of text.matchAll(/\]\((?!https?:|mailto:|#)([^)\s#]+)(?:#[^)]*)?\)/g)) {
      const path = posix.normalize(posix.join(posix.dirname(doc), decodeURI(m[1])))
      if (!exists(path)) missing.push([at(m.index), path])
    }
    for (const m of text.matchAll(/`([^`\s]+)`/g)) {
      if (!PATH.test(m[1]) || m[1].includes('...') || found(doc, m[1])) continue
      // "X was removed" is true exactly because X is gone.
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1).split('\n')[0]
      const heading = text.slice(0, m.index).match(/^#+ .*$/gm)?.pop() ?? ''
      if (!GONE.test(line) && !GONE.test(heading)) missing.push([at(m.index), m[1]])
    }
    for (const m of text.matchAll(/\b(React Router|React|Vite|TypeScript|Tailwind) (\d+)\b/g)) {
      const major = versions[VERSIONED[m[1]]]?.match(/\d+/)?.[0]
      if (major && major !== m[2]) out.push(`${at(m.index)}: says ${m[0]}, package.json has ${major}`)
    }
    for (const m of text.matchAll(/^\|\s*`(VETMIND_[A-Z0-9_]+)`\s*\|\s*`([^`|]*)`\s*\|/gm)) {
      const real = known.get(m[1])
      const other = defaults.get(m[1])
      if (real === undefined && other && !same(other.value, m[2])) out.push(`${at(m.index)}: default of ${m[1]} is "${m[2]}" here and "${other.value}" in ${other.at}`)
      defaults.set(m[1], { value: m[2], at: at(m.index) })
      if (real !== undefined && real !== '' && !same(real, m[2])) out.push(`${at(m.index)}: default of ${m[1]} is "${real}" in the code, not "${m[2]}"`)
    }
  }
  for (const [where, path] of missing) if (!ignored(path)) out.push(`${where}: ${path} does not exist`)

  const setup = [...docs, 'backend/.env.example'].map(now.text).join('\n')
  for (const name of product) if (!new RegExp(`\\b${name}\\b`).test(setup)) out.push(`setting ${name} is in no document; add it to ${name.startsWith('VITE_') ? 'README.md (§4)' : 'backend/.env.example'}`)
  for (const page of new Set(pages(now))) if (!now.text('README.md').includes(`\`${page}\``)) out.push(`page ${page} is not in the route table of README.md (§11)`)
  const maps = MAPS.map(now.text).join('\n')
  for (const dir of modules(now)) if (!maps.includes(dir.startsWith('src/') ? ` ${dir.split('/').pop()}/ ` : `\`${dir}/`)) out.push(`${dir}/ is not described in ${MAPS[dir.startsWith('src/') ? 1 : 0]}`)
  for (const [, name] of now.text(MAPS[1]).split(/^ {2}features\//m)[1]?.split(/^ {2}\w/m)[0].matchAll(/^ {4}([\w-]+)\//gm) ?? []) if (!exists(`src/features/${name}`)) out.push(`${MAPS[1]}: lists src/features/${name}/, which does not exist`)
  // A pattern that matches nothing is a rule that never loads, and nobody is told.
  for (const path of now.paths.filter((p) => /^\.claude\/rules\/.*\.md$/.test(p))) {
    const globs = [...(now.text(path).match(/^---\npaths:\n((?: {2}- .*\n)+)---/)?.[1] ?? '').matchAll(/- "([^"]+)"/g)].map((m) => m[1])
    if (!globs.length) out.push(`${path}: needs a "paths:" list, or it loads in every session`)
    for (const glob of globs) if (!now.paths.some((p) => globPattern(glob).test(p))) out.push(`${path}: "${glob}" matches no file, so the rule never loads for it`)
  }
  const always = now.text('CLAUDE.md').length
  if (always > ALWAYS_LOADED) out.push(`CLAUDE.md has ${always} characters, limit ${ALWAYS_LOADED}: it is paid for in every session; move detail to .claude/rules/ or a skill`)
  for (const path of now.paths.filter((p) => /^\.claude\/(agents\/[^/]+\.md|skills\/[^/]+\/SKILL\.md)$/.test(p))) {
    const name = path.match(/agents\/([^/]+)\.md$/)?.[1] ?? path.split('/')[2]
    const head = now.text(path).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    if (head.match(/^name:\s*(\S+)/m)?.[1] !== name || !/^description:\s*\S/m.test(head)) out.push(`${path}: needs "name: ${name}" and a description`)
    if (!now.text(SYSTEM).includes(`\`${name}\``)) out.push(`${path} is not described in ${SYSTEM}`)
  }
  return out
}

/** What this change means for the documents. `feature`: a feat commit or branch. */
export function impact({ before, now, files, feature = false, diff = {} }) {
  const out = { wrong: [], decide: [] }
  const touched = new Set(files.map((f) => f.path))
  const docs = now.paths.filter(isLivingDoc)
  const decide = (what, where) => { if (!where.some((d) => touched.has(d))) out.decide.push(`${what} -> ${where.join(', ')}`) }

  if (files.some((f) => /^backend\/app\/.*\.py$/.test(f.path))) {
    const [old, current] = [endpoints(before), endpoints(now)]
    const [oldModels, newModels] = [models(before), models(now)]
    const named = docs.map((d) => [d, endpointsNamed(now.text(d))])
    const reasons = new Map()
    for (const [route, api] of current) {
      const where = named.filter(([, list]) => list.some((e) => names(route, e))).map(([d]) => d)
      const was = old.get(route)
      if (!was) { if (!where.length) out.wrong.push(`new endpoint ${route} is in no document; add it to README.md (§12)`); continue }
      if (!where.length) continue
      const why = was.contract === api.contract ? [] : ['its parameters, access rule or status code']
      const [oldIn, newIn] = [fieldsOf(was.request, oldModels), fieldsOf(api.request, newModels)]
      for (const f of new Set([...Object.keys(oldIn), ...Object.keys(newIn)])) if (oldIn[f] !== newIn[f]) why.push(f)
      const [oldOut, newOut] = [fieldsOf(was.response, oldModels), fieldsOf(api.response, newModels)]
      // A new field in an answer breaks nobody; a removed or retyped one does.
      for (const f of Object.keys(oldOut)) if (oldOut[f] !== newOut[f]) why.push(f)
      const key = [...new Set(why)].sort().join(', ')
      if (key) reasons.set(key, [...(reasons.get(key) ?? []), [route, where]])
    }
    for (const [why, list] of reasons) decide(`documented API changed: ${list.slice(0, 3).map(([r]) => r).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''} (${why.slice(0, 160)})`, [...new Set(list.flatMap(([, w]) => w))])
  }
  const [had, has] = [settings(before).known, settings(now).known]
  for (const [name, value] of has) {
    if (had.has(name) && had.get(name) !== undefined && value !== undefined && had.get(name) !== value) {
      const where = [...docs, 'backend/.env.example'].filter((d) => new RegExp(`\\b${name}\\b`).test(now.text(d)))
      if (where.length) decide(`default of ${name} changed from "${had.get(name)}" to "${value}"`, where)
    }
  }
  const started = [new Set(services(before)), new Set(services(now))]
  const moved = [...started[0]].filter((s) => !started[1].has(s)).concat([...started[1]].filter((s) => !started[0].has(s)))
  if (moved.length) decide(`docker services or ports changed (${moved.join('; ')})`, SETUP)
  const scripts = [before, now].map((t) => Object.keys(JSON.parse(t.text('package.json') || '{}').scripts ?? {}))
  for (const name of scripts[1].filter((s) => !scripts[0].includes(s) && !docs.some((d) => now.text(d).includes(`npm run ${s}`)))) decide(`new npm script "${name}"`, ['README.md', 'CONTRIBUTING.md'])
  const hooks = files.some((f) => f.path === '.claude/settings.json')
  const frontmatter = files.filter((f) => /^\.claude\/(agents|skills)\/.*\.md$/.test(f.path) && before.text(f.path).split('\n---')[0] !== now.text(f.path).split('\n---')[0])
  if (hooks || frontmatter.length) decide(`agent, skill or hook setup changed (${[...frontmatter.map((f) => f.path), ...(hooks ? ['.claude/settings.json'] : [])].join(', ')})`, [SYSTEM])

  const product = files.some((f) => /^(src|backend\/app)\//.test(f.path) && !isTest(f.path))
  if (feature && product && !diff['CHANGELOG.md']?.added.some((l) => /^\s*-\s+\S/.test(l))) out.decide.push('new feature without a line under [Yayımlanmadı] -> CHANGELOG.md')

  // Only new copies count; a long sentence that already exists elsewhere will drift apart from it.
  for (const [path, { added, removed }] of Object.entries(diff).filter(([p]) => isLivingDoc(p))) {
    for (const line of new Set(added.map((l) => l.trim()).filter((l) => l.length > 120 && !/^[|\s:-]+$/.test(l)))) {
      const other = docs.find((d) => d !== path && now.text(d).includes(line))
      if (other && !removed.some((l) => l.trim() === line)) out.wrong.push(`${path}: repeats a passage of ${other}; link to it instead: "${line.slice(0, 60)}…"`)
    }
  }
  return out
}

export function run({ base = 'origin/main', cwd = ROOT, branch = git(['branch', '--show-current'], { cwd }).trim() } = {}) {
  const from = mergeBase(base, 'HEAD', cwd)
  const files = changedFiles({ base, cwd })
  const now = tree(cwd)
  const diff = parseDiff(git(['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-ext-diff', '-U0', from], { cwd }))
  for (const f of files.filter((x) => x.untracked && isLivingDoc(x.path))) diff[f.path] = { added: now.text(f.path).split('\n'), removed: [] }
  const subjects = git(['log', '--no-merges', '--format=%s', `${from}..HEAD`], { cwd })
  const feature = /^feat[(:!]/m.test(subjects) || /^feat\//.test(branch)
  const found = impact({ before: tree(cwd, files, from), now, files, feature, diff })
  // One question each: below a linked folder, such as backend/.venv in a worktree, git refuses the second and the whole call.
  const ignored = (path) => [path, `${path}/x`].some((p) => !!git(['check-ignore', p], { cwd, allowFail: true }).trim())
  const reason = git(['log', '--format=%B', `${from}..HEAD`], { cwd }).match(/^Docs-impact:\s*none\s*[-–—:]\s*(\S.{9,})$/im)?.[1] ?? null
  return { wrong: [...wrong(now, ignored), ...found.wrong], decide: found.decide, reason }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2)
  // CI checks out a commit, not a branch, and names the branch here.
  const { wrong: errors, decide, reason } = run({ base: argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : 'origin/main', branch: process.env.GITHUB_HEAD_REF || undefined })
  for (const e of errors) console.error(`WRONG   ${e}`)
  for (const d of decide) console.log(`DECIDE  ${d}`)
  if (decide.length && reason) console.log(`Declared: no documentation impact - ${reason}`)
  const open = decide.length > 0 && !reason
  if (open) console.log('Update a named document in this pull request, or add "Docs-impact: none - <why>" to a commit message.')
  if (!errors.length && !open) console.log('documentation: ok')
  process.exit(errors.length || open ? 1 : 0)
}
