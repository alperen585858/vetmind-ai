#!/usr/bin/env node
// Finds changes that weaken the checks themselves, plus files that must never be committed.
//   node .ai-kit/integrity.mjs [--base origin/main] [--ci] [--staged]
// blockers: always fail. weakened: fail in CI unless a commit in the range has a
// "Gate-change: <why>" line. notes: often legitimate, so they only point the reviewer there.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, changedFiles, config, git, isGate, isMain, isPrivate, isTest, mergeBase } from './lib.mjs'

export const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'], [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'], [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
  [/\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}\b/, 'LLM API key'], [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'GitHub token'],
  [/\bglpat-[\w-]{20,}/, 'GitLab token'], [/\bnpm_[A-Za-z0-9]{36}\b/, 'npm token'], [/\bxox[abeoprs]-[\w-]{10,}/, 'Slack token'],
]
const SKIPS = /\b(it|test|describe)\.(skip|only|todo|fixme)\b|\bxfail\b|\bskipif\b|pytest\.skip\(|mark\.skip\b|\btest\.fixme\(/
const SUPPRESSIONS = /#\s*noqa|#\s*type:\s*ignore|#\s*nosec|eslint-disable|@ts-(ignore|nocheck|expect-error)|pragma:\s*no cover/
const TEST_CASE = /^\s*(?:async\s+)?def test_|\b(?:it|test)(?:\.each\([^)]*\))?\(\s*['"`]/
const ASSERTION = /\bassert\b|\bexpect(?:\.\w+)?\(|pytest\.raises\(/
const TIMEOUT = /\b(\w*timeout\w*|retries)\b["']?\s*[:=]\s*([\d_]+)/i
const FLOORS = [[/((?:cov-)?fail-under)=(\d+)/g, 'coverage floor'], [/\b(branches|functions|lines|statements)['"]?\s*:\s*(\d+)/g, 'coverage threshold']]

/** Git quotes a name with a quote, a backslash or a control character in it, whatever core.quotePath says. */
const unquoted = (s) => { if (!/^"/.test(s)) return s; try { return JSON.parse(s.trim().replace(/\\([0-7]{3})/g, (_, n) => `\\u${parseInt(n, 8).toString(16).padStart(4, '0')}`).replace(/\\([av])/g, (_, x) => (x === 'a' ? '\\u0007' : '\\u000b'))) } catch { return s } }
/** Parses a unified diff into {path: {added: [], removed: []}}. */
export function parseDiff(text) {
  const out = {}
  let current = null
  let inHunk = false
  let oldPath = null
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) { inHunk = false; current = null; continue }
    if (line.startsWith('@@')) { inHunk = true; continue }
    if (!inHunk) {
      const named = unquoted(line.slice(4))
      if (line.startsWith('--- ')) oldPath = named.startsWith('a/') ? named.slice(2).trim() : null
      if (line.startsWith('+++ ')) {
        const path = named.startsWith('b/') ? named.slice(2).trim() : oldPath
        current = out[path] = { added: [], removed: [] }
      }
      continue
    }
    if (!current) continue
    if (line.startsWith('+')) current.added.push(line.slice(1))
    else if (line.startsWith('-')) current.removed.push(line.slice(1))
  }
  return out
}

const count = (lines, re) => lines.filter((line) => re.test(line)).length
const largest = (lines, re, group) => Math.max(-1, ...lines.map((line) => Number((line.match(re)?.[group] ?? '-1').replaceAll('_', ''))))

/** Every value of every named limit, in their order. One name can stand in several scopes. */
const floors = (lines, re) => { const out = new Map(); for (const line of lines) for (const [, name, n] of line.matchAll(re)) out.set(name, [...(out.get(name) ?? []), Number(n)]); return out }
/** The first limit that sank or went, as [before, now], or null. A scope that stays high, or rises, hides none that sinks. */
function sunk(was, now = []) {
  const down = (list) => [...list].sort((a, b) => b - a)
  // As many as before: each against the one in its place. Otherwise highest against highest, and none below the old lowest.
  const [a, b] = was.length === now.length ? [was, now] : [down(was), down(now)]
  const i = a.findIndex((v, n) => !(b[n] >= v))
  if (i >= 0) return [a[i], b[i] ?? 'removed']
  return Math.min(...now) < Math.min(...was) ? [Math.min(...was), Math.min(...now)] : null
}

/** Values that a program prints next to their names, and passwords inside an address. */
export const PRINTED = /(?<![\p{L}\p{N}_])([\p{L}\p{N}_]*(?:password|passwd|pwd|secret|token|api[_ -]?key|ş(?:i|İ)fre|parola)[\p{L}\p{N}_]*)(\\?["']?\s*[:=]\s*)(?:\\"[^\n]*?(?:\\"|$)|"(?:\\.|[^"\\\n])*"?|'[^'\n]*'?|\S+)/gimu
/** After "Authorization:" the whole value; "bearer" and "basic" are also words, so there only what looks like a key. */
const HEADER = /\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*)(?:\\?"(?:\\[^"]|[^"\\\n])*\\?"?|'[^'\n]*'?|[^\n]+)/gi
const BEARER = /\b((?:bearer|basic)\s+["']?)(?=[\w.~+/=-]*\d|[\w.~+/=-]{20})[\w.~+/=-]{6,}/gi
const FLAG = /(--?(?:password|passwd|token|secret|api-?key)[ =])(?!\*)(?:"[^"\n]*"?|'[^'\n]*'?|[^\s-]\S*)/gi
// Up to the last @ before the path: a password can contain one.
const LOGIN = /:\/\/[^\s/]+@/g
/** The whole key, not only the line that names it; of one that was cut off, the lines that look like it. */
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?:\s|\\n)+(?:(?:Proc-Type|DEK-Info):[^\n\\]*|[A-Za-z0-9+/=]{16,}))*/g
/** For every text of a program that is written down: what looks like a key does not get into a record. */
export const redact = (text) => SECRETS.reduce((t, [re]) => t.replace(new RegExp(re.source, [...new Set(`${re.flags}g`)].join('')), '***'), text.replace(KEY_BLOCK, '***').replace(LOGIN, '://***@').replace(HEADER, '$1***').replace(BEARER, '$1***').replace(FLAG, '$1***').replace(PRINTED, '$1$2***'))
export function inspect(files, diff) {
  const blockers = []
  const weakened = []
  const notes = []
  for (const f of files) {
    if (f.status === 'D') continue
    if (isPrivate(f.path) || /\.dump$/i.test(f.path)) blockers.push(`${f.path}: secrets, keys, databases and private files must not be committed`)
  }
  let tests = 0
  let assertions = 0
  for (const [path, { added, removed }] of Object.entries(diff)) {
    for (const [re, what] of SECRETS) if (added.some((line) => re.test(line))) blockers.push(`${path}: looks like a ${what}`)
    const kit = path.startsWith('.ai-kit/')
    if (isTest(path)) {
      tests += count(added, TEST_CASE) - count(removed, TEST_CASE)
      assertions += count(added, ASSERTION) - count(removed, ASSERTION)
      if (count(added, SKIPS) > count(removed, SKIPS)) weakened.push(`${path}: adds a skipped, focused or expected-to-fail test`)
    }
    if (/\.(py|[cm]?[jt]sx?)$/.test(path) && !kit && count(added, SUPPRESSIONS) > count(removed, SUPPRESSIONS)) notes.push(`${path}: adds a lint/type suppression`)
    if (isTest(path) || /(playwright|vitest|jest)\.config|workflows\//.test(path)) {
      const before = largest(removed, TIMEOUT, 2)
      if (before >= 0 && largest(added, TIMEOUT, 2) > before) weakened.push(`${path}: raises a timeout or retry count`)
    }
    for (const [re, what] of FLOORS) {
      const [was, now] = [floors(removed, re), floors(added, re)]
      for (const [name, before] of was) { const less = sunk(before, now.get(name)); if (less) weakened.push(`${path}: ${what} ${less[0]} -> ${less[1]}`) }
    }
    if (/baseline[^/]*\.(txt|json)$/.test(path) && added.length > removed.length) weakened.push(`${path}: baseline grows by ${added.length - removed.length}`)
  }
  const gates = Object.keys(diff).filter((path) => isGate(path))
  if (gates.length) notes.push(`quality gate changed: ${gates.join(', ')}`)
  if (tests < 0) weakened.push(`${-tests} fewer test case(s) overall`)
  if (assertions < 0) notes.push(`${-assertions} fewer assertion(s) overall`)
  return { blockers: [...new Set(blockers)], weakened: [...new Set(weakened)], notes: [...new Set(notes)] }
}

export function run({ base = config().base, staged = false, cwd = ROOT } = {}) {
  const diffArgs = ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-ext-diff', '-U0']
  if (staged) {
    const fields = git(['diff', '--cached', '--no-renames', '--name-status', '-z'], { cwd }).split('\0').filter(Boolean)
    const files = []
    for (let i = 0; i < fields.length; i += 2) files.push({ status: fields[i][0], path: fields[i + 1] })
    return inspect(files, parseDiff(git([...diffArgs, '--cached'], { cwd })))
  }
  const files = changedFiles({ base, cwd })
  const diff = parseDiff(git([...diffArgs, mergeBase(base, 'HEAD', cwd)], { cwd }))
  for (const f of files.filter((x) => x.untracked && x.blob)) diff[f.path] = { added: readFileSync(join(cwd, f.path), 'utf8').split('\n'), removed: [] }
  // Untracked personal files (PDFs, local compose files) are not part of the change until staged.
  return inspect(files.filter((f) => !f.untracked), diff)
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2)
  const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : config().base
  const { blockers, weakened, notes } = run({ base, staged: argv.includes('--staged') })
  for (const item of blockers) console.error(`BLOCKED   ${item}`)
  for (const item of weakened) console.log(`WEAKENED? ${item}`)
  for (const item of notes) console.log(`REVIEW    ${item}`)
  let failed = blockers.length > 0
  if (argv.includes('--ci') && weakened.length) {
    const reason = git(['log', '--format=%B', `${mergeBase(base)}..HEAD`]).match(/^Gate-change:\s*(\S.{9,})$/m)
    if (reason) console.log(`Declared gate change: ${reason[1]}`)
    else { failed = true; console.error('Checks were weakened. Undo it, or add a "Gate-change: <why>" line to a commit message so reviewers see it.') }
  }
  if (!failed) console.log('integrity: ok')
  process.exit(failed ? 1 : 0)
}
