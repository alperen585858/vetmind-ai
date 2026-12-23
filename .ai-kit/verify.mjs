#!/usr/bin/env node
// Runs the checks the current change needs and records the result for exactly this content.
//   node .ai-kit/verify.mjs               checks chosen from the changed files (documents included)
//   node .ai-kit/verify.mjs --quick       seconds, between the steps of a batch; never counts as verified
//   node .ai-kit/verify.mjs --full        every configured check
//   node .ai-kit/verify.mjs --skip NAME   leave one check out (recorded as "partial", not as passed)
//   node .ai-kit/verify.mjs --fresh       run also what has just passed on identical content
//   node .ai-kit/verify.mjs --status      what is verified and audited right now
//   node .ai-kit/verify.mjs --batch       the same, with the commits and changed files of this branch
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { ROOT, config, git, isCode, isGate, isMain, isTest, matches, mergeBase, needsAudit, readState, snapshot, writeState } from './lib.mjs'
import { run as integrity } from './integrity.mjs'
import { condense, keepOutput } from './run.mjs'
import { signature } from './learn.mjs'
import { currentBranch, log } from './state.mjs'

const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`
/** Commands for the changed tests; paths are given relative to the folder the command runs in. */
export function changedTestSteps(files, c = config()) {
  const left = files.filter((f) => f.status !== 'D' && isTest(f.path, c)).map((f) => f.path)
  return c.changedTests.flatMap(({ match, run, cwd = '' }) => {
    const mine = left.filter((p) => matches(p, match) && (!cwd || p.startsWith(`${cwd}/`)))
    return mine.length ? [{ name: `changed tests (${mine.length})`, run: run.replace('{files}', () => mine.map((p) => quote(cwd ? p.slice(cwd.length + 1) : p)).join(' ')), cwd }] : []
  })
}
/** @returns {{steps: object[], missing: string[], proves: boolean}} `proves`: at least one check of the project itself covers the change. */
export function plan(files, risk, { full = false, skip = [], c = config() } = {}) {
  const paths = files.filter((f) => isCode(f.path, c)).map((f) => f.path)
  const steps = [{ name: 'documentation', run: 'node .ai-kit/docs.mjs', builtin: true, quick: true }]
  const missing = []
  const covered = new Set()
  for (const check of c.checks) {
    const mine = paths.filter((p) => !check.when || matches(p, check.when))
    if (!mine.length && !full) continue
    if (skip.includes(check.name)) { missing.push(`skipped on request: ${check.name}`); continue }
    if (check.minRisk === 'high' && risk.level !== 'high' && !full) continue
    if (check.minRisk === 'medium' && !['medium', 'high'].includes(risk.level) && !full) continue
    for (const p of mine) covered.add(p)
    steps.push(check)
  }
  const open = paths.filter((p) => !covered.has(p) && !isGate(p, c))
  if (open.length) missing.push(`no configured check covers: ${open.slice(0, 8).join(', ')}${open.length > 8 ? ` and ${open.length - 8} more` : ''}`)
  const gates = paths.filter((p) => isGate(p, c))
  if (gates.length) missing.push(`only a reviewer can judge: ${gates.slice(0, 8).join(', ')}${gates.length > 8 ? ` and ${gates.length - 8} more` : ''}`)
  return { steps, missing, proves: !open.length || covered.size > 0 }
}
/** The part of a plan that takes seconds, plus the tests this change touches. */
export const quickSteps = (files, steps, c = config()) => [...steps.filter((s) => s.quick), ...changedTestSteps(files, c)]
/** A quick result never replaces the result of a full run on the same content. */
export const keepsReceipt = (existing) => !!existing && !existing.quick

function execute({ name, run, cwd = '', env = {} }, root = ROOT) {
  const started = Date.now()
  // The commands come from the project's own configuration, like package.json scripts.
  const r = spawnSync(run, { cwd: join(root, cwd), env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: true })
  const output = `${r.stdout || ''}${r.stderr || ''}${r.error ? String(r.error) : ''}`
  return { name, ok: r.status === 0, exit: r.status, seconds: Math.round((Date.now() - started) / 100) / 10, output }
}

/** The same without blocking, so that several can run at once. */
function start({ name, run, cwd = '', env = {} }, root = ROOT) {
  return new Promise((done) => {
    const started = Date.now()
    let output = ''
    const child = spawn(run, { cwd: join(root, cwd), env: { ...process.env, ...env }, shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { if (output.length < 64e6) output += d })
    const end = (exit) => done({ name, ok: exit === 0, exit, seconds: Math.round((Date.now() - started) / 100) / 10, output })
    child.on('error', (e) => { output += String(e); end(null) })
    child.on('close', end)
  })
}
/** Runs steps in their order, at most `parallel` at once. After a failure nothing new is started. report is called in order. */
export async function runSteps(steps, { parallel = 1, report = () => true, root = ROOT } = {}) {
  let ok = true
  const groups = steps.reduce((g, s) => { if (s.alone || !g.length || g.at(-1)[0].alone) g.push([s]); else g.at(-1).push(s); return g }, [])
  for (const group of groups) {
    if (!ok) break
    const waiting = [...group]
    const results = new Map()
    let shown = 0
    const work = async () => {
      while (ok && waiting.length) {
        const s = waiting.shift()
        const r = parallel > 1 ? await start(s, root) : execute(s, root)
        results.set(s, r)
        if (!r.ok && !s.reminds) ok = false
        while (shown < group.length && results.has(group[shown])) { report(group[shown], results.get(group[shown])); shown++ }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, group.length)) }, work))
    // One that was started later and had finished when an earlier one was not started any more.
    for (const s of group.slice(shown)) if (results.has(s)) report(s, results.get(s))
  }
  return ok
}
/**
 * Every file as it is now, tracked, untracked or ignored, the installed packages and the environment. Two equal values
 * mean the same inputs, as far as they are on this machine: a database or a service is not in it. null: too much to say.
 */
export function inputs(cwd = ROOT, c = config()) {
  // A folder of another user, or a file that is gone by the time it is read: then nothing is known to be the same.
  try { return everything(cwd, c) } catch (e) { if (e.code && e.syscall) return null; throw e }
}
function everything(cwd) {
  const all = new Map(git(['ls-files', '-s', '-z'], { cwd }).split('\0').filter(Boolean).map((l) => { const [meta, path] = l.split('\t'); const [mode, id] = meta.split(' '); return [path, `${mode} ${id}`] }))
  for (const path of `${git(['diff-files', '--name-only', '-z'], { cwd })}${git(['ls-files', '-o', '--exclude-standard', '-z'], { cwd })}`.split('\0').filter(Boolean)) {
    const at = lstatSync(join(cwd, path), { throwIfNoEntry: false })
    if (!at) { all.delete(path); continue }
    const body = at.isSymbolicLink() ? Buffer.from(readlinkSync(join(cwd, path))) : at.isFile() ? readFileSync(join(cwd, path)) : Buffer.from('')
    all.set(path, `${at.isSymbolicLink() ? '120000' : at.mode & 0o100 ? '100755' : '100644'} ${createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex')}`)
  }
  // An ignored file can decide a check as well: built output, a local setting, generated code. Installed packages are
  // known by the record of the package manager; what a tool keeps only for its own speed decides nothing.
  const hash = createHash('sha256').update(`${process.version} ${process.platform}\0${surroundings()}`)
  for (const [path, id] of [...all].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${path}\0${id}\0`)
  const real = realpathSync(cwd)
  /** What a link stands for. Inside of the folder its target is counted anyway; a folder elsewhere is too much to say. */
  const behind = (path) => {
    const to = readlinkSync(path)
    const at = statSync(path, { throwIfNoEntry: false })
    if (!at || realpathSync(path).startsWith(real + sep)) return to
    return at.isFile() && at.size < 8 * 1024 * 1024 ? `${to} ${createHash('sha1').update(readFileSync(path)).digest('hex')}` : null
  }
  for (const [path, id] of all) if (id.startsWith('120000') && lstatSync(join(cwd, path), { throwIfNoEntry: false })?.isSymbolicLink()) { const to = behind(join(cwd, path)); if (to === null) return null; hash.update(`${path}\0${to}\0`) }
  let left = 20_000
  let bytes = 64 * 1024 * 1024
  const take = (path) => {
    const at = lstatSync(join(cwd, path), { throwIfNoEntry: false })
    const name = path.replace(/\/$/, '').split('/').pop()
    if (!at || CACHES.has(name)) return true
    // Also behind a link, as in a worktree that shares them.
    if (['node_modules', '.venv', 'venv'].includes(name) && statSync(join(cwd, path), { throwIfNoEntry: false })?.isDirectory()) { hash.update(`${path}\0${packages(join(cwd, path))}\0`); return true }
    if (at.isDirectory()) {
      return readdirSync(join(cwd, path)).sort().every((f) => take(`${path.replace(/\/$/, '')}/${f}`))
    }
    // More than can be read in a moment: then nothing is known to be the same.
    if (--left < 0 || (bytes -= at.size) < 0) return false
    if (at.isSymbolicLink()) { const to = behind(join(cwd, path)); hash.update(`${path}\0${to}\0`); return to !== null }
    hash.update(`${path}\0${at.isFile() ? createHash('sha1').update(readFileSync(join(cwd, path))).digest('hex') : ''}\0`)
    return true
  }
  const ignored = git(['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'], { cwd }).split('\0').filter(Boolean)
  return ignored.sort().every(take) ? hash.digest('hex') : null
}
/** What the package manager wrote down about what is installed; for Python the packages and their records by name and time. */
function packages(dir) {
  const mark = (p) => { const s = statSync(join(dir, p), { throwIfNoEntry: false }); return s ? `${p} ${s.mtimeMs} ${s.size}` : '' }
  const inside = (p) => (existsSync(join(dir, p)) ? readdirSync(join(dir, p)).sort() : [])
  const sites = [...inside('lib').map((v) => `lib/${v}/site-packages`), 'Lib/site-packages']
  return ['.', '.package-lock.json', '.yarn-integrity', '.modules.yaml', 'pyvenv.cfg'].map(mark).concat(sites.flatMap((s) => inside(s).map((f) => mark(`${s}/${f}`)))).join('\0')
}
const CACHES = new Set(['.git', '.pytest_cache', '.mypy_cache', '.ruff_cache', '__pycache__', '.eslintcache', '.DS_Store'])
/** The environment a check sees, without what differs between two calls and decides nothing. */
const surroundings = () => JSON.stringify(Object.entries(process.env).filter(([k]) => !/^(_|PWD|OLDPWD|SHLVL|COLUMNS|LINES|WINDOWID|TERM.*|COLORTERM|SSH_.*|XPC_.*|TMPDIR|CLAUDE.*|NODE_TEST_CONTEXT)$/.test(k)).sort(([a], [b]) => (a < b ? -1 : 1)))
const passKey = (step, tree) => createHash('sha256').update(JSON.stringify([tree, step.name, step.run, step.cwd ?? '', step.env ?? {}])).digest('hex').slice(0, 24)

/** A temporary checkout of one commit, with the shared folders linked into it. Gone afterwards, whatever happens. */
export function inCheckout(commit, work, { cwd = ROOT, c = config() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-kit-proof-'))
  const links = []
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, commit], { cwd })
    for (const link of c.proofLinks) {
      const to = join(dir, link)
      if (!existsSync(join(cwd, link)) || existsSync(to)) continue
      mkdirSync(dirname(to), { recursive: true })
      symlinkSync(join(cwd, link), to)
      links.push(to)
    }
    return work(dir)
  } finally {
    for (const to of links) if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(to)
    git(['worktree', 'remove', '--force', dir], { cwd, allowFail: true })
    rmSync(dir, { recursive: true, force: true })
  }
}
/** Runs the changed tests against the old product code. A regression test must fail there. */
export function redCheck(files, { cwd = ROOT, base = config().base, c = config() } = {}) {
  if (!files.some((f) => isCode(f.path, c) && !isTest(f.path, c) && !isGate(f.path, c))) return { result: 'not needed', detail: 'no product code changed' }
  const tests = files.filter((f) => f.status !== 'D' && isTest(f.path, c))
  if (!tests.length) return { result: 'no test', detail: 'product code changed but no test did' }
  const steps = changedTestSteps(files, c)
  if (!steps.length) return { result: 'not configured', detail: 'no "changedTests" command matches the changed tests' }
  return inCheckout(mergeBase(base, 'HEAD', cwd), (dir) => {
    for (const f of tests) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true })
      cpSync(join(cwd, f.path), join(dir, f.path))
    }
    const failing = steps.map((s) => execute(s, dir)).filter((r) => !r.ok)
    const tail = failing.map((r) => r.output.trim().split('\n').slice(-3).join(' ').slice(-300)).join(' | ')
    return failing.length ? { result: 'proved', detail: `fails on the old code: ${tail}` } : { result: 'not proved', detail: 'the changed tests also pass on the old code' }
  }, { cwd, c })
}

export function status(current, receipt, audit, c = config()) {
  if (!current.id) return { verified: true, audited: true, text: `No code changes against ${c.base}.` }
  const mine = receipt?.id === current.id ? receipt : null
  const reviewed = audit?.id === current.id ? audit : null
  const needed = needsAudit(current.risk, c)
  const text = [
    `fingerprint ${current.id} | risk ${current.risk.level} (${current.risk.reasons.join(', ')})`,
    `checks: ${mine ? mine.result : 'not run on this content'}${mine?.steps?.some((s) => s.reused !== undefined) ? ` (${mine.steps.filter((s) => s.reused !== undefined).map((s) => s.name).join(', ')}: passed shortly before on identical content)` : ''}`,
    ...(mine?.notRun ?? []).map((m) => `NOT RUN: ${m}`),
    `audit: ${!needed ? 'not required' : reviewed ? reviewed.verdict : 'required, not done on this content'}`,
  ].join('\n')
  return { verified: mine?.result === 'passed', audited: !needed || reviewed?.verdict === 'APPROVE', text }
}

async function main(argv) {
  const c = config()
  const current = snapshot()
  if (argv.includes('--status') || argv.includes('--batch')) {
    console.log(status(current, current.id && readState(`verify-${current.id}`), current.id && readState(`audit-${current.id}`)).text)
    if (argv.includes('--batch')) {
      const from = mergeBase()
      console.log(`\nbase: ${c.base} at ${from}\n\n${git(['log', '--oneline', '--no-merges', '-20', `${from}..HEAD`])}\n${git(['diff', '--stat=100', from])}`)
    }
    return 0
  }
  if (!current.id) {
    console.log(`No code changes against ${c.base}; only the documentation check applies.`)
    const docs = execute({ name: 'documentation', run: 'node .ai-kit/docs.mjs' })
    console.log(docs.output.trim())
    return docs.ok ? 0 : 1
  }
  console.log(`risk: ${current.risk.level} (${current.risk.reasons.join(', ')})`)
  const quick = argv.includes('--quick')
  const skip = argv.filter((_, i) => argv[i - 1] === '--skip')
  const unknown = skip.filter((name) => !c.checks.some((check) => check.name === name))
  if (unknown.length) { console.error(`no check is named: ${unknown.join(', ')}`); return 2 }
  const planned = plan(current.files, current.risk, { full: argv.includes('--full'), skip })
  const steps = quick ? quickSteps(current.files, planned.steps) : planned.steps
  const missing = quick ? ['everything else: run "node .ai-kit/verify.mjs" when the batch is complete'] : planned.missing
  const gate = integrity()
  const results = []
  gate.weakened.forEach((w) => console.log(`WEAKENED? ${w}`))
  gate.notes.forEach((n) => console.log(`REVIEW  ${n}`))
  gate.blockers.forEach((b) => console.log(`BLOCKED ${b}`))
  let failed = gate.blockers.length > 0
  let reason = null
  // What passed a moment ago on files that are all the same is evidence for them. Failures are never taken over, and
  // nothing is at high risk.
  const passes = readState('passes') ?? {}
  const since = Date.now() - c.verify.reuseMinutes * 60_000
  const may = !argv.includes('--fresh') && !argv.includes('--full') && c.verify.reuseMinutes > 0 && current.risk.level !== 'high'
  const tree = may || c.verify.reuseMinutes > 0 ? inputs(ROOT, c) : null
  const fresh = {}
  const todo = []
  for (const step of failed ? [] : steps) {
    const was = may && tree && !step.builtin && step.reuse !== false ? passes[passKey(step, tree)] : null
    if (!was || !(Date.parse(was.at) > since)) { todo.push(quick && step.builtin ? { ...step, reminds: true } : step); continue }
    console.log(`SAME  ${step.name}  passed at ${was.at.slice(11, 16)} UTC on identical content (${was.seconds}s then)`)
    results.push({ name: step.name, ok: true, exit: 0, seconds: 0, reused: was.seconds, at: was.at, summary: 'passed before on identical content' })
  }
  const report = (step, r) => {
    // Documents are finished with the batch, so here they are a reminder.
    if (quick && !r.ok && step.builtin) { console.log(`LATER documentation\n${r.output.trim()}`); return }
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${r.seconds}s`)
    if (!r.ok) {
      const part = condense(r.output, false)
      if (!part.complete) console.log(`${part.shown} of ${part.lines} lines; all of it: ${keepOutput(r.output)}`)
      console.log(part.text)
    }
    results.push({ name: r.name, ok: r.ok, exit: r.exit, seconds: r.seconds, summary: r.output.trim().split('\n').slice(-2).join(' ').slice(0, 200) })
    if (!r.ok) { failed = true; reason ??= { failed: r.name, signature: signature(r.name, r.output) } } else if (!step.builtin && tree) fresh[passKey(step, tree)] = { at: new Date().toISOString(), seconds: r.seconds }
  }
  await runSteps(todo, { parallel: c.verify.parallel, report })
  let red = { result: 'skipped', detail: quick ? 'quick run' : 'an earlier check failed' }
  if (!quick && !failed) {
    red = redCheck(current.files)
    console.log(`regression proof: ${red.result} - ${red.detail}`)
    const fix = /^fix\//.test(git(['branch', '--show-current']).trim())
    if (fix && red.result === 'not proved') { failed = true; console.log('FAIL  a fix/ branch needs a test that fails without the fix') }
  }
  missing.forEach((m) => console.log(`NOT RUN  ${m}`))
  // A check that edits files, or an edit made meanwhile, must not inherit this result.
  if (snapshot().id !== current.id) { console.log('FAIL  the code changed while the checks ran; run verify again'); return 1 }
  // Something else changed meanwhile, or a check wrote files: then nobody knows on what it passed.
  if (tree && Object.keys(fresh).length && inputs(ROOT, c) === tree) Object.assign(passes, fresh)
  writeState('passes', Object.fromEntries(Object.entries(passes).filter(([, p]) => Date.parse(p.at) > since).slice(-100)))
  const result = failed ? 'failed' : quick ? 'quick' : skip.length || !planned.proves ? 'partial' : 'passed'
  if (!quick || !keepsReceipt(readState(`verify-${current.id}`))) writeState(`verify-${current.id}`, { id: current.id, result, quick, risk: current.risk, steps: results, notRun: missing, weakened: gate.weakened, regressionProof: red, at: new Date().toISOString() })
  // The history learn.mjs and quality.mjs read. No output is kept, only its first failing line.
  log('runs', { id: current.id, branch: currentBranch(), quick, result, ...reason, risk: current.risk.level, files: current.files.filter((f) => isCode(f.path)).map((f) => f.path).slice(0, 30), steps: results.map(({ name, ok, seconds, reused }) => ({ name, ok, seconds, ...(reused !== undefined ? { reused } : {}) })) })
  if (result === 'partial' && !planned.proves) console.log('No check of this project covers the change. Add one under "checks" in .ai-kit/config.json.')
  console.log(`\n${result.toUpperCase()}  ${current.id}${result === 'passed' && needsAudit(current.risk) ? '  - next: the auditor agent must review this content' : ''}`)
  return failed ? 1 : 0
}
if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(`verify: ${error.message}`); process.exit(1) })
}
