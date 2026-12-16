#!/usr/bin/env node
// Runs the checks the current change needs and records the result for exactly this content.
//   node .ai-kit/verify.mjs               checks chosen from the changed files (documents included)
//   node .ai-kit/verify.mjs --quick       seconds, between the steps of a batch; never counts as verified
//   node .ai-kit/verify.mjs --full        every configured check
//   node .ai-kit/verify.mjs --skip NAME   leave one check out (recorded as "partial", not as passed)
//   node .ai-kit/verify.mjs --status      what is verified and audited right now
//   node .ai-kit/verify.mjs --batch       the same, with the commits and changed files of this branch
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

/** Runs the changed tests against the old product code. A regression test must fail there. */
export function redCheck(files, { cwd = ROOT, base = config().base, c = config() } = {}) {
  if (!files.some((f) => isCode(f.path, c) && !isTest(f.path, c) && !isGate(f.path, c))) return { result: 'not needed', detail: 'no product code changed' }
  const tests = files.filter((f) => f.status !== 'D' && isTest(f.path, c))
  if (!tests.length) return { result: 'no test', detail: 'product code changed but no test did' }
  const steps = changedTestSteps(files, c)
  if (!steps.length) return { result: 'not configured', detail: 'no "changedTests" command matches the changed tests' }
  const dir = mkdtempSync(join(tmpdir(), 'ai-kit-proof-'))
  const links = []
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, mergeBase(base, 'HEAD', cwd)], { cwd })
    for (const f of tests) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true })
      cpSync(join(cwd, f.path), join(dir, f.path))
    }
    for (const link of c.proofLinks) {
      const to = join(dir, link)
      if (!existsSync(join(cwd, link)) || existsSync(to)) continue
      mkdirSync(dirname(to), { recursive: true })
      symlinkSync(join(cwd, link), to)
      links.push(to)
    }
    const failing = steps.map((s) => execute(s, dir)).filter((r) => !r.ok)
    const tail = failing.map((r) => r.output.trim().split('\n').slice(-3).join(' ').slice(-300)).join(' | ')
    return failing.length ? { result: 'proved', detail: `fails on the old code: ${tail}` } : { result: 'not proved', detail: 'the changed tests also pass on the old code' }
  } finally {
    for (const to of links) if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(to)
    git(['worktree', 'remove', '--force', dir], { cwd, allowFail: true })
    rmSync(dir, { recursive: true, force: true })
  }
}

export function status(current, receipt, audit, c = config()) {
  if (!current.id) return { verified: true, audited: true, text: `No code changes against ${c.base}.` }
  const mine = receipt?.id === current.id ? receipt : null
  const reviewed = audit?.id === current.id ? audit : null
  const needed = needsAudit(current.risk, c)
  const text = [
    `fingerprint ${current.id} | risk ${current.risk.level} (${current.risk.reasons.join(', ')})`,
    `checks: ${mine ? mine.result : 'not run on this content'}`,
    ...(mine?.notRun ?? []).map((m) => `NOT RUN: ${m}`),
    `audit: ${!needed ? 'not required' : reviewed ? reviewed.verdict : 'required, not done on this content'}`,
  ].join('\n')
  return { verified: mine?.result === 'passed', audited: !needed || reviewed?.verdict === 'APPROVE', text }
}

function main(argv) {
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
  for (const step of failed ? [] : steps) {
    const r = execute(step)
    // Documents are finished with the batch, so here they are a reminder.
    if (quick && !r.ok && step.builtin) { console.log(`LATER documentation\n${r.output.trim()}`); continue }
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${r.seconds}s`)
    if (!r.ok) {
      const part = condense(r.output, false)
      if (!part.complete) console.log(`${part.shown} of ${part.lines} lines; all of it: ${keepOutput(r.output)}`)
      console.log(part.text)
    }
    results.push({ name: r.name, ok: r.ok, exit: r.exit, seconds: r.seconds, summary: r.output.trim().split('\n').slice(-2).join(' ').slice(0, 200) })
    if (!r.ok) { failed = true; reason = { failed: r.name, signature: signature(r.name, r.output) }; break }
  }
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
  const result = failed ? 'failed' : quick ? 'quick' : skip.length || !planned.proves ? 'partial' : 'passed'
  if (!quick || !keepsReceipt(readState(`verify-${current.id}`))) writeState(`verify-${current.id}`, { id: current.id, result, quick, risk: current.risk, steps: results, notRun: missing, weakened: gate.weakened, regressionProof: red, at: new Date().toISOString() })
  // The history learn.mjs and quality.mjs read. No output is kept, only its first failing line.
  log('runs', { id: current.id, branch: currentBranch(), quick, result, ...reason, risk: current.risk.level, files: current.files.filter((f) => isCode(f.path)).map((f) => f.path).slice(0, 30), steps: results.map(({ name, ok, seconds }) => ({ name, ok, seconds })) })
  if (result === 'partial' && !planned.proves) console.log('No check of this project covers the change. Add one under "checks" in .ai-kit/config.json.')
  console.log(`\n${result.toUpperCase()}  ${current.id}${result === 'passed' && needsAudit(current.risk) ? '  - next: the auditor agent must review this content' : ''}`)
  return failed ? 1 : 0
}
if (isMain(import.meta.url)) {
  try { process.exit(main(process.argv.slice(2))) } catch (error) { console.error(`verify: ${error.message}`); process.exit(1) }
}
