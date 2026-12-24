#!/usr/bin/env node
// Runs the checks the current change needs and records the result for exactly this content.
//   npm run verify                 checks chosen from the changed files (documents included)
//   npm run verify -- --quick      seconds, between the steps of a batch; never counts as verified
//   npm run verify -- --full       whole backend suite and every mapped browser test
//   npm run verify -- --no-e2e     skip the browser (recorded as "partial", not as passed)
//   npm run verify -- --status     what is verified and audited right now
//   npm run verify -- --files      for the auditor: the rules to read, and every file its report must name
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ROOT, git, isCode, isTest, mergeBase, needsAudit, readState, snapshot, writeState, isMain } from './lib.mjs'
import { loadMap, specsFor } from './app-map.mjs'
import { globPattern } from './docs.mjs'
import { run as integrity } from './integrity.mjs'

const isWindows = process.platform === 'win32'
const PYTHON = join(ROOT, 'backend', '.venv', isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python')
const npx = (...args) => ['npx', ['--no-install', ...args]]

/** Tests that reach a changed module directly or through one importer. null = run everything. */
export function backendTests(paths, root = ROOT) {
  const app = paths.filter((p) => /^backend\/app\/.*\.py$/.test(p))
  const direct = paths.filter((p) => /^backend\/tests\/test_[^/]+\.py$/.test(p) && existsSync(join(root, p)))
  const shared = paths.some((p) => /^backend\/(requirements[^/]*\.txt|pytest\.ini|fixtures\/|migrations\/|tests\/(?!test_))/.test(p) || /^backend\/app\/(settings|main|container|http_policy)\.py$/.test(p) || /^backend\/app\/(storage|schemas)\//.test(p))
  if (shared) return null
  if (!app.length) return direct.map((p) => p.slice('backend/'.length))
  const read = (dir) => readdirSync(join(root, dir), { recursive: true }).map(String).filter((f) => f.endsWith('.py')).map((f) => {
    const path = `${dir}/${f.replaceAll('\\', '/')}`
    return { path, text: readFileSync(join(root, path), 'utf8') }
  })
  const dotted = (p) => p.slice('backend/'.length).replace(/(\/__init__)?\.py$/, '').replaceAll('/', '.')
  const uses = (text, mod) => {
    const cut = mod.lastIndexOf('.')
    return new RegExp(`\\b${mod.replaceAll('.', '\\.')}\\b`).test(text)
      || new RegExp(`from ${mod.slice(0, cut).replaceAll('.', '\\.')} import [^\\n]*\\b${mod.slice(cut + 1)}\\b`).test(text)
  }
  const modules = new Set(app.map(dotted))
  // The composition root imports everything, so following it would select every test.
  const sources = read('backend/app').filter((f) => !/\/(main|container|deps)\.py$/.test(f.path))
  for (const f of sources) if (app.some((p) => uses(f.text, dotted(p)))) modules.add(dotted(f.path))
  const stems = app.map((p) => p.split('/').pop().replace('.py', '')).filter((s) => s.length > 3 && s !== '__init__')
  // API modules are tested through their URL, not through an import.
  const urls = app.filter((p) => p.startsWith('backend/app/api/') && existsSync(join(root, p))).flatMap((p) => {
    const text = readFileSync(join(root, p), 'utf8')
    const prefixes = [...text.matchAll(/APIRouter\([^)]*?prefix="([^"]+)"/g)].map((m) => m[1])
    const segments = [...text.matchAll(/@\w*router\.\w+\(\s*"(\/[\w-]+)/g)].map((m) => m[1])
    return prefixes.flatMap((prefix) => (prefix === '/api/v1' ? segments.map((s) => prefix + s) : [prefix]))
  })
  const picked = new Set(direct)
  for (const t of read('backend/tests').filter((f) => /\/test_[^/]+\.py$/.test(f.path))) {
    if ([...modules].some((m) => uses(t.text, m)) || stems.some((s) => t.path.includes(s)) || urls.some((u) => t.text.includes(u))) picked.add(t.path)
  }
  return picked.size ? [...picked].map((p) => p.slice('backend/'.length)).sort() : null
}

export const PROTECTED_SERVERS_NEEDED =
  'E2E_NO_WEBSERVER is set, but the auth-on tests need their own auth-on servers: start them with ' +
  'E2E_PROTECTED=1 E2E_BACKEND_PORT=<port> node scripts/e2e-backend.mjs (and a Vite proxying to it), ' +
  'then set E2E_PROTECTED_BASE_URL and E2E_PROTECTED_API_URL.'

/** Environment for the auth-on browser run. With servers passed in (E2E_NO_WEBSERVER) the
 *  demo servers are auth off, so the run needs its own pair; null when they are not given,
 *  so the step fails instead of testing clinic isolation against an auth-off backend. */
export function protectedE2eEnv(env = process.env) {
  if (!env.E2E_NO_WEBSERVER) return { E2E_PROTECTED: '1' }
  if (!env.E2E_PROTECTED_BASE_URL || !env.E2E_PROTECTED_API_URL) return null
  return { E2E_PROTECTED: '1', E2E_BASE_URL: env.E2E_PROTECTED_BASE_URL, E2E_API_URL: env.E2E_PROTECTED_API_URL }
}

export function plan(files, risk, { full = false, e2e = true } = {}) {
  const paths = files.filter((f) => isCode(f.path)).map((f) => f.path)
  const any = (re) => paths.some((p) => re.test(p))
  const steps = []
  const missing = []
  const add = (name, [cmd, args], options = {}) => steps.push({ name, cmd, args, ...options })
  add('architecture', ['node', ['scripts/quality/architecture.mjs']])
  add('app map', ['node', ['scripts/quality/app-map.mjs']])
  add('documentation', ['node', ['scripts/quality/docs.mjs']])
  if (any(/^(scripts\/quality|\.claude|\.githooks)\//)) add('gate self-tests', ['node', ['--test', 'scripts/quality/quality.test.mjs']])
  const frontend = any(/^(src|e2e|public)\/|^(package(-lock)?\.json|tsconfig\.json|index\.html|[a-z]+\.config\.[jt]s)$/)
  if (frontend) {
    add('typecheck', npx('tsc', '--noEmit'))
    add('eslint', npx('eslint', '.', '--quiet'))
    add('vitest', npx('vitest', 'run', '--reporter=dot'))
    if (any(/^(package|vite\.config|index\.html|src\/(main|App|app\/|shared\/))/)) {
      add('build', npx('vite', 'build', '--logLevel', 'error'))
      add('bundle budget', ['node', ['scripts/check-bundle.mjs', 'dist']])
    }
  }
  if (any(/^backend\//)) {
    const backend = { cwd: join(ROOT, 'backend') }
    add('ruff', [PYTHON, ['-m', 'ruff', 'check', '.']], backend)
    add('mypy', [PYTHON, ['scripts/mypy_gate.py']], backend)
    if (any(/^backend\/app\//)) add('bandit', [PYTHON, ['-m', 'bandit', '-q', '-r', 'app', '-ll', '-ii', '--skip', 'B608,B310,B614']], backend)
    const tests = full ? null : backendTests(paths)
    if (tests === null || tests.length) add(tests ? `pytest (${tests.length} files)` : 'pytest (all)', [PYTHON, ['-m', 'pytest', '-q', '--tb=short', '-p', 'no:cacheprovider', ...(tests || [])]], backend)
    if (any(/^backend\/(migrations|app\/storage)\//)) {
      if (process.env.VETMIND_TEST_DATABASE_URL) add('postgres', [PYTHON, ['-m', 'pytest', '-q', '--tb=short', '-m', 'postgres']], backend)
      else missing.push('PostgreSQL tests need VETMIND_TEST_DATABASE_URL; CI runs them')
    }
    if (any(/^backend\/app\//)) add('architecture diagram', [PYTHON, ['scripts/generate_architecture_doc.py', '--check']], backend)
  }
  if (any(/^evaluation\//)) add('evaluation tests', [PYTHON, ['-m', 'pytest', 'evaluation/tests', '-q', '--tb=short', '-p', 'no:cacheprovider']], { env: { PYTHONPATH: '.:backend' } })
  for (const script of paths.filter((p) => p.endsWith('.sh') && existsSync(join(ROOT, p)))) add(`syntax ${script}`, ['bash', ['-n', script]])
  const unchecked = paths.filter((p) => /(^|\/)(Dockerfile|docker[^/]*)|^\.github\/workflows\/|\.sh$|alembic\.ini$/.test(p))
  if (unchecked.length) missing.push(`no local check proves these work: ${unchecked.join(', ')}`)
  if (any(/^ml\//)) missing.push('ML tests need torch; CI runs them')
  const { specs, protectedSpecs, mobile } = specsFor(full ? Object.values(loadMap()).flatMap((a) => a.paths) : paths)
  const wanted = full || risk.level === 'medium' || risk.level === 'high' || paths.some((p) => p.startsWith('e2e/'))
  if (wanted && (specs.length || protectedSpecs.length)) {
    if (!e2e) missing.push(`browser tests skipped: ${[...specs, ...protectedSpecs].join(', ')}`)
    else {
      if (specs.length) add(`browser (${specs.length} specs)`, npx('playwright', 'test', '--project=desktop-chrome', ...(mobile ? ['--project=mobile-chrome'] : []), '--reporter=line', ...specs))
      if (protectedSpecs.length) {
        const name = `browser, auth on (${protectedSpecs.length} specs)`
        const env = protectedE2eEnv()
        if (env) add(name, npx('playwright', 'test', '--project=e2e-protected', '--reporter=line', ...protectedSpecs), { env })
        else add(name, ['node', ['-e', `console.error(${JSON.stringify(PROTECTED_SERVERS_NEEDED)}); process.exit(1)`]])
      }
    }
  }
  return { steps, missing }
}

/** The part of a plan that takes seconds, plus the tests this change touches. */
export function quickSteps(files, steps) {
  const fast = ['architecture', 'app map', 'documentation', 'gate self-tests', 'typecheck', 'ruff', 'mypy']
  const tests = files.filter((f) => f.status !== 'D' && isTest(f.path)).map((f) => f.path)
  const front = tests.filter((p) => /^src\/.*\.test\.tsx?$/.test(p))
  const back = tests.filter((p) => /^backend\/tests\/test_[^/]+\.py$/.test(p)).map((p) => p.slice('backend/'.length))
  const out = steps.filter((s) => fast.includes(s.name))
  if (front.length) out.push({ name: `vitest (${front.length} changed)`, cmd: 'npx', args: ['--no-install', 'vitest', 'run', '--reporter=dot', ...front] })
  if (back.length) out.push({ name: `pytest (${back.length} changed)`, cmd: PYTHON, args: ['-m', 'pytest', '-q', '--tb=short', '-p', 'no:cacheprovider', ...back], cwd: join(ROOT, 'backend') })
  return out
}
/** A quick result never replaces the result of a full run on the same content. */
export const keepsReceipt = (existing) => !!existing && !existing.quick

function execute({ name, cmd, args, cwd = ROOT, env = {} }) {
  const started = Date.now()
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: isWindows && cmd === 'npx' })
  const output = `${r.stdout || ''}${r.stderr || ''}${r.error ? String(r.error) : ''}`
  return { name, ok: r.status === 0, exit: r.status, seconds: Math.round((Date.now() - started) / 100) / 10, output }
}

/** Runs the changed tests against the old product code. A regression test must fail there. */
export function redCheck(files, { cwd = ROOT, base = 'origin/main' } = {}) {
  const changed = files.filter((f) => isTest(f.path) && f.status !== 'D')
  const front = changed.filter((f) => /^src\/.*\.test\.ts$/.test(f.path)).map((f) => f.path)
  const back = changed.filter((f) => /^backend\/tests\/test_[^/]+\.py$/.test(f.path)).map((f) => f.path)
  const source = files.some((f) => /^(src|backend\/app)\//.test(f.path) && !isTest(f.path))
  if (!source) return { result: 'not needed', detail: 'no product code changed' }
  if (!front.length && !back.length) return { result: 'no test', detail: 'product code changed but no unit test did' }
  const dir = mkdtempSync(join(tmpdir(), 'vetmind-red-'))
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, mergeBase(base, 'HEAD', cwd)], { cwd })
    for (const f of changed) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true })
      cpSync(join(cwd, f.path), join(dir, f.path))
    }
    const runs = []
    if (front.length) {
      symlinkSync(join(cwd, 'node_modules'), join(dir, 'node_modules'), 'junction')
      runs.push(execute({ name: 'vitest', cmd: 'npx', args: ['--no-install', 'vitest', 'run', '--reporter=dot', ...front], cwd: dir }))
    }
    if (back.length) runs.push(execute({ name: 'pytest', cmd: PYTHON, args: ['-m', 'pytest', '-q', '--tb=line', '-p', 'no:cacheprovider', ...back.map((p) => p.slice(8))], cwd: join(dir, 'backend') }))
    const failing = runs.filter((r) => !r.ok)
    const tail = failing.map((r) => r.output.trim().split('\n').slice(-3).join(' ').slice(-300)).join(' | ')
    return failing.length ? { result: 'proved', detail: `fails on the old code: ${tail}` } : { result: 'not proved', detail: 'the changed tests also pass on the old code' }
  } finally {
    git(['worktree', 'remove', '--force', dir], { cwd, allowFail: true })
    rmSync(dir, { recursive: true, force: true })
  }
}

export function status(current, receipt, audit) {
  if (!current.id) return { verified: true, audited: true, text: 'No code changes against origin/main.' }
  const verified = receipt?.id === current.id && receipt.result === 'passed'
  const audited = !needsAudit(current.risk) || (audit?.id === current.id && audit.verdict === 'APPROVE')
  const text = [
    `fingerprint ${current.id} | risk ${current.risk.level} (${current.risk.reasons.join(', ')})`,
    `checks: ${receipt?.id === current.id ? receipt.result : 'not run on this content'}`,
    ...(receipt?.id === current.id && receipt.notRun?.length ? receipt.notRun.map((m) => `NOT RUN: ${m}`) : []),
    `audit: ${!needsAudit(current.risk) ? 'not required' : audit?.id === current.id ? audit.verdict : 'required, not done on this content'}`,
    ...(audit?.id === current.id ? audit.skipped || [] : []).map((line) => `NOT REVIEWED: ${line}`),
  ].join('\n')
  return { verified, audited, text }
}

/** The area rules that belong to these files. They load by themselves when a file is opened, not from a diff. */
export function rulesFor(paths, root = ROOT) {
  const dir = '.claude/rules'
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir)).filter((name) => name.endsWith('.md')).sort().map((name) => `${dir}/${name}`).filter((rule) => {
    const head = readFileSync(join(root, rule), 'utf8').split(/^---\s*$/m)[1] || ''
    const globs = [...head.matchAll(/^\s*-\s*"?([^"\r\n]+)"?\s*$/gm)].map((m) => m[1])
    return globs.some((glob) => paths.some((path) => globPattern(glob).test(path)))
  })
}

/** What `--files` prints for the auditor. */
export function auditList(files, root = ROOT) {
  const paths = files.map((f) => f.path)
  return [...rulesFor(paths, root).map((rule) => `RULES: ${rule}`), ...paths.filter(isCode).map((path) => `FILE: ${path}`)]
}

function main(argv) {
  const current = snapshot()
  if (argv.includes('--files')) {
    auditList(current.files).forEach((line) => console.log(line))
    return 0
  }
  if (argv.includes('--status')) {
    console.log(status(current, current.id && readState(`verify-${current.id}`), current.id && readState(`audit-${current.id}`)).text)
    return 0
  }
  if (!current.id) {
    console.log('No code changes against origin/main; only the documentation check applies.')
    const docs = execute({ name: 'documentation', cmd: 'node', args: ['scripts/quality/docs.mjs'] })
    console.log(docs.output.trim())
    return docs.ok ? 0 : 1
  }
  console.log(`risk: ${current.risk.level} (${current.risk.reasons.join(', ')})`)
  const quick = argv.includes('--quick')
  const planned = plan(current.files, current.risk, { full: argv.includes('--full'), e2e: !argv.includes('--no-e2e') })
  const steps = quick ? quickSteps(current.files, planned.steps) : planned.steps
  const missing = quick ? ['everything else: run "npm run verify" when the batch is complete'] : planned.missing
  const gate = integrity()
  const results = []
  gate.weakened.forEach((w) => console.log(`WEAKENED? ${w}`))
  gate.notes.forEach((n) => console.log(`REVIEW  ${n}`))
  gate.blockers.forEach((b) => console.log(`BLOCKED ${b}`))
  let failed = gate.blockers.length > 0
  for (const step of failed ? [] : steps) {
    const r = execute(step)
    // Documents are finished with the batch, so here they are a reminder.
    if (quick && !r.ok && r.name === 'documentation') { console.log(`LATER documentation\n${r.output.trim()}`); continue }
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${r.seconds}s`)
    if (!r.ok) console.log(r.output.trim().split('\n').slice(-40).join('\n'))
    results.push({ name: r.name, ok: r.ok, exit: r.exit, seconds: r.seconds, summary: r.output.trim().split('\n').slice(-2).join(' ').slice(0, 200) })
    if (!r.ok) { failed = true; break }
  }
  let red = { result: 'skipped', detail: 'an earlier check failed' }
  if (quick) red = { result: 'skipped', detail: 'quick run' }
  else if (!failed) {
    red = redCheck(current.files)
    console.log(`regression proof: ${red.result} - ${red.detail}`)
    const fix = /^fix\//.test(git(['branch', '--show-current']).trim())
    if (fix && red.result === 'not proved') { failed = true; console.log('FAIL  a fix/ branch needs a test that fails without the fix') }
  }
  missing.forEach((m) => console.log(`NOT RUN  ${m}`))
  // A check that edits files, or an edit made meanwhile, must not inherit this result.
  if (snapshot().id !== current.id) { console.log('FAIL  the code changed while the checks ran; run verify again'); return 1 }
  const skipped = argv.includes('--no-e2e') && missing.some((m) => m.startsWith('browser'))
  const result = failed ? 'failed' : quick ? 'quick' : skipped ? 'partial' : 'passed'
  if (!quick || !keepsReceipt(readState(`verify-${current.id}`))) writeState(`verify-${current.id}`, { id: current.id, result, quick, risk: current.risk, steps: results, notRun: missing, weakened: gate.weakened, regressionProof: red, at: new Date().toISOString() })
  console.log(`\n${result.toUpperCase()}  ${current.id}${!failed && !quick && needsAudit(current.risk) ? '  - next: the auditor agent must review this content' : ''}`)
  return failed ? 1 : 0
}
if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)))
