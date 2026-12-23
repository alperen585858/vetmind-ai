#!/usr/bin/env node
// Keeps the documentation true, and makes a change say what it means for the documentation.
//   node .ai-kit/docs.mjs [--base origin/main] [--all]
// wrong:    a document and the code disagree. Statements that were already wrong before this change
//           are only counted; --all lists them.
// decide:   something a document describes changed. Update one of the named documents, or write
//           "Docs-impact: none - <why>" in a commit message.
// This script never edits a document.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { ROOT, changedFiles, config, git, globPattern, isCode, isGate, isMain, isTest, matches, mergeBase } from './lib.mjs'
import { parseDiff } from './integrity.mjs'

/** Current documents. Records describe one moment (history, plans, results) and are not checked. */
export const isLivingDoc = (path, c = config()) => /\.md$/.test(path) && path !== c.progressFile && path !== c.memory.file && !matches(path, c.docs.records)

/** The repository as it is now, or as it was: {paths, text(path)}. */
export function tree(cwd = ROOT, files = null, base = null) {
  const now = git(['ls-files', '-co', '--exclude-standard', '-z'], { cwd }).split('\0').filter((p) => p && existsSync(join(cwd, p)))
  const cache = new Map()
  const read = (path) => {
    if (!cache.has(path)) { let text = ''; try { text = readFileSync(join(cwd, path), 'utf8') } catch { /* missing, or a folder */ } cache.set(path, text) }
    return cache.get(path)
  }
  if (!files) return { paths: [...new Set(now)], text: read }
  // The old tree is the new one with only the changed files taken back.
  const changed = new Map(files.map((f) => [f.path, f]))
  const paths = [...new Set([...now.filter((p) => changed.get(p)?.status !== 'A'), ...files.filter((f) => f.status === 'D').map((f) => f.path)])]
  return { paths, text: (path) => {
    if (!changed.has(path)) return read(path)
    if (!cache.has(`old ${path}`)) cache.set(`old ${path}`, changed.get(path).status === 'A' ? '' : git(['show', `${base}:${path}`], { cwd }))
    return cache.get(`old ${path}`)
  } }
}
/** Not in the tree and still no false statement: what git ignores, and the name of a branch, unless it is a link. */
export function elsewhere(cwd = ROOT) {
  let refs = null
  return (path, how) => {
    refs ??= new Set(git(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], { cwd, allowFail: true }).split('\n').map((r) => r.replace(/^refs\/(heads|remotes\/[^/]+)\//, '')))
    return (how !== 'link' && refs.has(path)) || (!/^\.\./.test(path) && !!git(['check-ignore', '--', path, `${path}/x`], { cwd, allowFail: true }).trim())
  }
}
/**
 * What the installer wrote is nobody's repetition: its files and its block in CLAUDE.md, while they are as it left them.
 * Whoever copies from them repeats all the same. Only in the repository of the kit is template/ where they come from.
 */
function written(t) {
  let manifest = {}
  try { manifest = JSON.parse(t.text('.ai-kit/manifest.json') || '{}') ?? {} } catch { /* damaged: kit.mjs says so */ }
  const files = manifest.files ?? {}
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  const origin = t.paths.includes('bin/ai-kit.mjs') && t.paths.includes('template/.ai-kit/lib.mjs')
  const block = (path) => (path === 'CLAUDE.md' ? t.text(path).match(/<!-- ai-kit:start[\s\S]*?ai-kit:end -->/)?.[0] ?? '' : '')
  return {
    from: (path) => origin && path.startsWith('template/'),
    file: (path) => !!files[path] && sha(t.text(path)) === files[path],
    // A line that stands outside of the block as well was written by somebody else too.
    line: (path, line) => { const own = block(path); return !!own && sha(own) === manifest.block && own.includes(line) && !t.text(path).replace(own, '').includes(line) },
  }
}
const npmScripts = (t) => { try { return Object.keys(JSON.parse(t.text('package.json') || '{}').scripts ?? {}) } catch { return [] } }
/** Name of every setting -> is it read by product code (not only by tests)? */
function settings(t, c) {
  const found = new Map()
  if (!c.docs.settings) return found
  const { pattern, code } = c.docs.settings
  for (const path of t.paths.filter((p) => matches(p, code))) for (const [name] of t.text(path).matchAll(new RegExp(pattern, 'g'))) found.set(name, found.get(name) || !isTest(path, c))
  return found
}

const GONE = /\bremoved\b|\bdeleted\b|\bno longer\b|\bdo not add\b/i
const FILE = /^[\w@.-]+(\/[\w@.[\]-]+)+\.\w{1,5}$/
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Statements in living documents that the repository contradicts. */
export function wrong(now, ignored = () => false, c = config()) {
  const out = []
  const docs = now.paths.filter((p) => isLivingDoc(p, c))
  const files = new Set(now.paths)
  const folders = new Set(now.paths.flatMap((p) => p.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))))
  const exists = (path) => { const p = path.replace(/\/$/, ''); return p === '.' || files.has(p) || folders.has(p) || (/[*{]/.test(p) && now.paths.some((f) => globPattern(p).test(f) || globPattern(`${p}/**`).test(f))) }
  // Documents shorten paths: `llm/factory.py` may be server/app/llm/factory.py.
  const found = (doc, path) => ['', `${posix.dirname(doc)}/`].some((from) => exists(posix.normalize(from + path))) || now.paths.some((p) => p.endsWith(`/${path.replace(/^(\.\.?\/)+/, '')}`))
  // Text in backticks is a path when it starts in a folder of this repository or ends like a file.
  const isPath = (text) => /^[\w@.[\]{},*/-]+$/.test(text) && text.includes('/') && !text.startsWith('/') && !text.includes('...') && (folders.has(text.split('/')[0]) || FILE.test(text))
  const missing = []
  const scripts = npmScripts(now)
  for (const doc of docs) {
    const text = now.text(doc)
    const at = (index) => `${doc}:${text.slice(0, index).split('\n').length}`
    if (files.has('package.json')) for (const m of text.matchAll(/\bnpm run (?:-s )?(\w[\w:-]*)/g)) if (!scripts.includes(m[1])) out.push(`${at(m.index)}: package.json has no script "${m[1]}"`)
    for (const m of text.matchAll(/\]\((?![a-z][a-z+.-]*:|#|\/|<)([^)\s#]+)(?:#[^)]*)?\)/gi)) {
      let target = m[1]
      try { target = decodeURI(target) } catch { /* not an encoded address */ }
      const path = posix.normalize(posix.join(posix.dirname(doc), target))
      if (!path.startsWith('..') && !exists(path)) missing.push([at(m.index), path, 'link'])
    }
    for (const m of text.matchAll(/`([^`\s]+)`/g)) {
      if (!isPath(m[1]) || found(doc, m[1])) continue
      // "X was removed" is true exactly because X is gone.
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1).split('\n')[0]
      const heading = text.slice(0, m.index).match(/^#+ .*$/gm)?.pop() ?? ''
      if (!GONE.test(line) && !GONE.test(heading)) missing.push([at(m.index), m[1]])
    }
  }
  for (const [where, path, how] of missing) if (!ignored(path, how)) out.push(`${where}: ${path} does not exist`)

  const known = settings(now, c)
  if (c.docs.settings) {
    const listed = [...new Set([...docs, ...c.docs.settings.documentedIn])].filter((p) => files.has(p))
    for (const doc of listed) now.text(doc).split('\n').forEach((line, i) => { for (const [name] of line.matchAll(new RegExp(c.docs.settings.pattern, 'g'))) if (!known.has(name)) out.push(`${doc}:${i + 1}: nothing reads the setting ${name}`) })
    const all = listed.map(now.text).join('\n')
    for (const [name, product] of known) if (product && !new RegExp(`(?<!\\w)${literal(name)}(?!\\w)`).test(all)) out.push(`setting ${name} is in no document; add it to ${c.docs.settings.documentedIn[0]}`)
  }
  // A pattern that matches nothing is a rule that never loads, and nobody is told.
  for (const path of now.paths.filter((p) => /^\.claude\/rules\/.*\.md$/.test(p))) {
    const head = now.text(path).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    const list = head.match(/^paths:((?:\n\s*- .*)+|.*)/m)?.[1] ?? ''
    const globs = [...list.matchAll(/"([^"]+)"|'([^']+)'|- ([^\s"']+)/g)].map((m) => m[1] ?? m[2] ?? m[3])
    if (!globs.length) out.push(`${path}: needs a "paths:" list, or it loads in every session`)
    for (const glob of globs) if (!now.paths.some((p) => globPattern(glob).test(p))) out.push(`${path}: "${glob}" matches no file, so the rule never loads for it`)
  }
  const always = now.text('CLAUDE.md').length
  if (always > c.docs.alwaysLoadedLimit) out.push(`CLAUDE.md has ${always} characters, limit ${c.docs.alwaysLoadedLimit}: it is paid for in every session; move detail to .claude/rules/ or a skill`)
  for (const path of now.paths.filter((p) => /^\.claude\/(agents\/[^/]+\.md|skills\/[^/]+\/SKILL\.md)$/.test(p))) {
    const head = now.text(path).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    if (!/^description:\s*\S/m.test(head) || (path.includes('/agents/') && !/^name:\s*\S/m.test(head))) out.push(`${path}: needs a ${path.includes('/agents/') ? 'name and a ' : ''}description, or nothing knows when to use it`)
  }
  return out
}

/** What this change means for the documents. `feature`: a feat commit or branch. */
export function impact({ before, now, files, feature = false, diff = {}, c = config() }) {
  const out = { wrong: [], decide: [] }
  const touched = new Set(files.map((f) => f.path))
  const docs = now.paths.filter((p) => isLivingDoc(p, c))
  const decide = (what, where) => { if (!where.some((d) => touched.has(d))) out.decide.push(`${what} -> ${where.join(', ')}`) }
  for (const { when, update, what } of c.docs.impact) {
    const hit = files.filter((f) => matches(f.path, when) && !isTest(f.path, c)).map((f) => f.path)
    if (hit.length) decide(`${what || 'documented files changed'} (${hit.slice(0, 3).join(', ')}${hit.length > 3 ? ` and ${hit.length - 3} more` : ''})`, update)
  }
  const old = npmScripts(before)
  for (const name of npmScripts(now)) if (!old.includes(name) && docs.length && !docs.some((d) => now.text(d).includes(`npm run ${name}`)) && !['test', 'start'].includes(name)) decide(`new npm script "${name}"`, ['README.md'])
  const product = files.some((f) => isCode(f.path, c) && !isTest(f.path, c) && !isGate(f.path, c))
  if (c.docs.changelog && feature && product && !diff[c.docs.changelog]?.added.some((l) => /^\s*[-*]\s+\S/.test(l))) out.decide.push(`new feature without a line -> ${c.docs.changelog}`)
  // Only new copies count; a long sentence that already exists elsewhere will drift apart from it.
  const kit = written(now)
  for (const [path, { added, removed }] of Object.entries(diff).filter(([p]) => isLivingDoc(p, c) && !kit.file(p))) {
    for (const line of new Set(added.map((l) => l.trim()).filter((l) => l.length > 120 && !/^[|\s:-]+$/.test(l) && !kit.line(path, l)))) {
      const other = docs.find((d) => d !== path && now.text(d).includes(line) && !(kit.from(path) && (kit.file(d) || kit.line(d, line))))
      if (other && !removed.some((l) => l.trim() === line)) out.wrong.push(`${path}: repeats a passage of ${other}; link to it instead: "${line.slice(0, 60)}…"`)
    }
  }
  return out
}

/** The same statement on another line, or with another count, is not a new mistake. */
const key = (message) => message.replace(/\d+/g, '#')
export function run({ base = config().base, cwd = ROOT, branch = git(['branch', '--show-current'], { cwd }).trim() } = {}) {
  const from = mergeBase(base, 'HEAD', cwd)
  const files = changedFiles({ base, cwd })
  const now = tree(cwd)
  const before = tree(cwd, files, from)
  const diff = parseDiff(git(['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-ext-diff', '-U0', from], { cwd }))
  for (const f of files.filter((x) => x.untracked && isLivingDoc(x.path))) diff[f.path] = { added: now.text(f.path).split('\n'), removed: [] }
  const subjects = git(['log', '--no-merges', '--format=%s', `${from}..HEAD`], { cwd })
  const feature = /^feat[(:!]/m.test(subjects) || /^feat\//.test(branch)
  const found = impact({ before, now, files, feature, diff })
  const ignored = elsewhere(cwd)
  const reason = git(['log', '--format=%B', `${from}..HEAD`], { cwd }).match(/^Docs-impact:\s*none\s*[-–—:]\s*(\S.{9,})$/im)?.[1] ?? null
  const was = new Set(wrong(before, ignored).map(key))
  const all = wrong(now, ignored)
  return { wrong: [...all.filter((m) => !was.has(key(m))), ...found.wrong], old: all.filter((m) => was.has(key(m))), decide: found.decide, reason }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2)
  try {
    // CI checks out a commit, not a branch, and names the branch here.
    const { wrong: errors, old, decide, reason } = run({ base: argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : undefined, branch: process.env.GITHUB_HEAD_REF || undefined })
    for (const e of errors) console.error(`WRONG   ${e}`)
    if (argv.includes('--all')) for (const e of old) console.log(`OLD     ${e}`)
    else if (old.length) console.log(`${old.length} statement(s) were already wrong before this change; --all lists them`)
    for (const d of decide) console.log(`DECIDE  ${d}`)
    if (decide.length && reason) console.log(`Declared: no documentation impact - ${reason}`)
    const open = decide.length > 0 && !reason
    if (open) console.log('Update a named document in this change, or add "Docs-impact: none - <why>" to a commit message.')
    if (!errors.length && !open) console.log('documentation: ok')
    process.exit(errors.length || open ? 1 : 0)
  } catch (error) { console.error(`documentation: ${error.message}`); process.exit(1) }
}
