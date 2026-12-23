#!/usr/bin/env node
// Improve something against criteria that were fixed beforehand, and stop in time.
//   node .ai-kit/loop.mjs start "faster import" --check "npm test" --score "node bench.mjs" --better lower [--target 200] [--rounds 5]
//        [--scope "src/**,lib/a.js"] [--watch "lower 5 node size.mjs"] [--gain 3] [--repeat 5] [--minutes 60] [--review]
//   node .ai-kit/loop.mjs round "cache the parsed header" --because "<what limits it now, and where that was seen>"
//   node .ai-kit/loop.mjs findings <file>                      what somebody else found in this round
//   node .ai-kit/loop.mjs show | end
// --check must succeed (repeatable). --score prints a number; the last one in its output counts, with --repeat the
// median. --watch is a number that may get worse by this many percent at most. --gain: an improvement below these
// percent is noise. --review: a round is finished only when somebody who did not write it found nothing serious.
// All of it is fixed at the start. A change outside of --scope, or of what measures, does not count.
// Every round is kept as a commit outside all branches, so the best one can be taken back.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { judgement, median } from './compare.mjs'
import { commandsIn } from './hooks/guard.mjs'
import { ROOT, git, isMain, isPrivate, matches } from './lib.mjs'
import { run as integrity } from './integrity.mjs'
import { alike } from './reason.mjs'
import { condense } from './run.mjs'
import { cli, currentBranch, load, log, options, readLog, runCheck, save, slug } from './state.mjs'

const PATIENCE = 2
/** The working tree as a commit nobody has checked out. Neither the index nor any branch changes. */
export function keepState(ref, cwd = ROOT) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-kit-index-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
    const run = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    run('read-tree', 'HEAD')
    // Keys and private files that nobody ignored stay out, also of a commit that no branch knows.
    const secret = run('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter((f) => f && isPrivate(f))
    run('add', '-A')
    if (secret.length) run('rm', '--cached', '-q', '--', ...secret)
    const commit = run('commit-tree', run('write-tree'), '-p', 'HEAD', '-m', ref)
    run('update-ref', ref, commit)
    return commit
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
/** "1,234.5" is one number: a comma before exactly three digits separates thousands. In "10-20" the line is no sign. */
export const lastNumber = (text) => { const all = text.match(/(?:(?<![\w.)])-)?(?:(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?|(?<!\d)\.\d+)(?:e[+-]?\d+)?/gi); return all ? Number(all.at(-1).replaceAll(',', '')) : null }
const better = (a, b, how) => (b === null ? a !== null : a !== null && (how === 'lower' ? a < b : a > b))

/** Better by more than the noise: the fixed gain, or what the state before any change varied by. */
const gained = (a, b, loop) => better(a, b, loop.better) && (b === null || Math.abs(a - b) >= Math.max(Math.abs(b) * (loop.gain ?? 0) / 100, loop.rounds[0]?.spread ?? 0))
/** A round that may count: nothing fails, nothing was weakened, paid elsewhere or changed outside of the scope. */
const counts = (r) => r.passed && !r.weakened.length && !r.findings?.some((f) => f.serious)
/** The best round: all checks pass, then the score. An invalid round never counts. */
export function best(loop) {
  return loop.rounds.filter(counts).reduce((top, r) => (!top || (loop.score && gained(r.score, top.score, loop)) ? r : top), null)
}
/** keep, refine or reject: what to do with the change of the last round. */
export function decision(loop) {
  const now = loop.rounds.at(-1)
  if (!now.n) return null
  return best(loop) === now || (!loop.score && counts(now)) ? 'KEEP' : counts(now) ? 'REJECT: take it back, it brought nothing that can be told from noise' : now.weakened.length ? 'REJECT: take it back' : 'REFINE: repair what is named, or take it back'
}
export function verdict(loop) {
  const now = loop.rounds.at(-1)
  const top = best(loop)
  const unread = loop.review && now.n > 0 && !now.findings
  const reached = !unread && !(loop.review && !now.n) && counts(now) && (!loop.score || (top === now && loop.target !== null && now.score !== null && (loop.better === 'lower' ? now.score <= loop.target : now.score >= loop.target)))
  if (reached) return { stop: true, why: 'the criteria are met' }
  if (unread && counts(now)) return { stop: false, why: 'somebody who did not write it has to look at this round first (findings)' }
  if (loop.minutes && Date.now() - Date.parse(loop.rounds[0].at) >= loop.minutes * 60_000) return { stop: true, why: `the ${loop.minutes} minutes are used` }
  if (now.n >= loop.max) return { stop: true, why: `all ${loop.max} rounds are used` }
  const since = now.n - (top?.n ?? 0)
  if (now.n > 0 && since >= PATIENCE) return { stop: true, why: `${since} rounds without an improvement; another approach is needed, not another try` }
  return { stop: false, why: now.weakened.length ? `this round does not count: ${now.weakened.some((w) => !w.startsWith('outside: ')) ? 'a check was weakened' : 'something outside of the scope was changed'}` : !now.passed ? 'a check fails' : !counts(now) ? 'a serious finding is open' : 'better is possible' }
}
/** The scripts that measure. What is improved can be measured by itself: then it has to be in the scope. */
function measures(loop, cwd) {
  const here = (f) => existsSync(join(cwd, f)) && statSync(join(cwd, f)).isFile()
  const scripts = () => { try { return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts ?? {} } catch { return {} } }
  const of = (command, depth = 0) => commandsIn(command).flatMap(([name = '', ...args]) => {
    const files = args.filter((a) => !a.startsWith('-') && here(a))
    if (/^(npm|pnpm|yarn|bun)$/.test(name)) {
      const words = args.filter((a) => !a.startsWith('-') && !['run', 'run-script'].includes(a))
      const said = scripts()[words[0] === 't' ? 'test' : words[0]]
      if (said !== undefined) return depth > 3 ? [] : ['package.json', ...of(said, depth + 1)]
    }
    if (name === 'make') return ['Makefile', 'makefile', 'GNUmakefile'].filter(here)
    if (/(^|\/)(node|bun|deno|python[\d.]*|ruby|perl|php|sh|bash|zsh)$/.test(name)) return files.slice(0, 1)
    return here(name) ? [name] : []
  })
  return [...new Set([...loop.checks, loop.score, ...(loop.watch ?? []).map((w) => w.command)].filter(Boolean).flatMap((c) => of(c)).map((f) => f.replace(/^\.\//, '')))]
}
function number(command, loop, cwd, failures) {
  const all = []
  for (let i = 0; i < (loop.repeat ?? 1); i++) {
    const r = runCheck(command, { cwd })
    if (r.refused) throw new Error(`${command}: ${r.output}`)
    const value = r.ok ? lastNumber(r.output) : null
    if (value === null) { failures.push(`${command}\nprinted no number${r.ok ? '' : ', and failed'}`); return { value } }
    all.push(value)
  }
  return { value: median(all), spread: Math.max(...all) - Math.min(...all) }
}
function judge(loop, note, cwd, because) {
  const n = loop.rounds.length
  const failures = []
  for (const command of loop.checks) { const r = runCheck(command, { cwd }); if (!r.ok) { failures.push(`${command}\n${condense(r.output, false).text}`); if (r.refused) throw new Error(`${command}: ${r.output}`) } }
  let score = null
  let spread = 0
  if (loop.score && !failures.length) ({ value: score, spread = 0 } = number(loop.score, loop, cwd, failures))
  const watched = []
  // Without its first number nothing could be watched, so that one is taken also when a check fails.
  if (!n || !failures.length) for (const w of loop.watch ?? []) {
    const { value } = number(w.command, loop, cwd, failures)
    if (!n && value === null) throw new Error(`--watch cannot be measured now: ${w.command}`)
    const was = loop.rounds[0]?.watched?.[watched.length]
    watched.push(value)
    if (n && value !== null && Number.isFinite(was) && (w.better === 'lower' ? value - was : was - value) > Math.abs(was) * w.percent / 100) failures.push(`${w.command}\n${was} became ${value}; at most ${w.percent} percent worse was agreed`)
  }
  // An easier test is not a better result. Without a base branch there is nothing to compare with.
  let weakened = []
  try { weakened = integrity({ cwd }).weakened } catch { /* said by verify */ }
  const ref = `refs/ai-kit/loop/${slug(loop.branch)}/${n}`
  const commit = keepState(ref, cwd)
  if (n) {
    const changed = git(['diff', '--name-only', '-z', '--no-renames', loop.rounds[0].commit, commit], { cwd }).split('\0').filter(Boolean)
    const scope = loop.scope ?? []
    const out = changed.filter((f) => (scope.length ? !matches(f, scope) : loop.measures?.includes(f)))
    weakened = [...weakened, ...out.slice(0, 5).map((f) => `outside: ${f}${loop.measures?.includes(f) ? ' measures this; name it in --scope only if it is what gets improved' : ''}`)]
  }
  loop.rounds.push({ n, note, ...(because ? { because } : {}), passed: !failures.length, score, ...(spread ? { spread } : {}), ...(watched.length ? { watched } : {}), weakened, commit, at: new Date().toISOString() })
  return failures
}
export function show(loop, failures = []) {
  const top = best(loop)
  const { stop, why } = verdict(loop)
  return [
    `goal: ${loop.goal}`,
    ...loop.rounds.map((r) => `${r === top ? '*' : ' '} ${r.n}  ${r.passed ? 'pass' : 'FAIL'}${loop.score ? `  ${r.score ?? '-'}` : ''}  ${r.note}${r.weakened.length ? `  DOES NOT COUNT: ${r.weakened.join('; ')}` : ''}`),
    ...failures,
    ...(loop.rounds.at(-1).findings ?? []).map((f) => `${f.serious ? 'SERIOUS' : 'look at'}: ${f.aspect}, ${f.at}: ${f.what}${f.change ? ` -> ${f.change}` : ''}`),
    decision(loop) ?? '',
    `${stop ? 'STOP' : 'CONTINUE'}: ${why}`,
    stop && top && top !== loop.rounds.at(-1) ? `Round ${top.n} was the best. See what came after it: git diff ${top.commit.slice(0, 12)}. Take back the files that made it worse: git restore --source ${top.commit.slice(0, 12)} -- <file>` : '',
  ].filter(Boolean).join('\n')
}
export function main(argv, cwd = ROOT) {
  const [command, ...rest] = argv
  const o = options(rest, { many: ['check', 'watch'], flags: ['review'] })
  const branch = currentBranch(cwd)
  const name = `loops/${slug(branch)}`
  const loop = load(name, null, cwd)
  if (command === 'start') {
    if (loop) throw new Error('a loop is open on this branch: "show" it, or "end" it first')
    if (!o._.length || !(o.check.length || o.score)) throw new Error('a loop needs a goal and at least one --check or --score, decided before the first change')
    if (o.score && !['lower', 'higher'].includes(o.better)) throw new Error('--better is lower or higher')
    const next = { goal: o._.join(' '), branch, checks: o.check, score: o.score ?? null, better: o.better, target: o.target === undefined ? null : Number(o.target), max: Math.min(Number(o.rounds ?? 5), 20), rounds: [] }
    const few = (name, top) => { if (o[name] === undefined) return undefined; const v = Number(o[name]); if (!(v > 0 && v <= top)) throw new Error(`--${name} is a number up to ${top}`); return v }
    if (Number.isNaN(next.target) || !(next.max > 0)) throw new Error('--target and --rounds are numbers')
    Object.assign(next, { gain: few('gain', 100), repeat: few('repeat', 15), minutes: few('minutes', 600), review: o.review, scope: (o.scope ?? '').split(',').map((g) => g.trim()).filter(Boolean) })
    next.watch = o.watch.map((w) => { const [, how, percent, command] = /^(lower|higher)\s+(\d+(?:\.\d+)?)\s+(.+)$/.exec(w) ?? []; if (!command) throw new Error('--watch "lower|higher <percent it may get worse> <command that prints a number>"'); return { better: how, percent: Number(percent), command } })
    next.measures = measures(next, cwd)
    if (next.scope.some((g) => /^[*/.]+$/.test(g))) throw new Error('--scope names what may be changed, not everything')
    const failures = judge(next, 'before any change', cwd)
    save(name, next, cwd)
    return show(next, failures)
  }
  if (!loop) throw new Error('no loop is open on this branch')
  if (command === 'show') return show(loop)
  if (command === 'round') {
    if (verdict(loop).stop) throw new Error(`the loop has stopped: ${verdict(loop).why}. "end" it`)
    const idea = o._.join(' ')
    if (!idea || !o.because) throw new Error('round "<the idea>" --because "<what limits the result now, and where you saw it>"')
    if (loop.review && loop.rounds.at(-1).n && !loop.rounds.at(-1).findings) throw new Error('the last round was not judged by somebody else yet: findings <file>')
    const tried = [...loop.rounds.filter((r) => r.n && r !== best(loop)).map((r) => r.note), ...readLog('loops', cwd).filter((l) => alike(l.goal, loop.goal, 0.6)).flatMap((l) => l.useless ?? [])].find((t) => alike(t, idea))
    if (tried && !o.different) throw new Error(`tried before without success: "${tried}". Another idea, or --different "<what is different now>"`)
    const failures = judge(loop, idea, cwd, o.because)
    save(name, loop, cwd)
    return show(loop, failures)
  }
  if (command === 'findings') {
    const now = loop.rounds.at(-1)
    if (!now.n) throw new Error('there is no round to judge yet')
    const d = judgement(JSON.parse(readFileSync(o._[0], 'utf8')))
    // A second look adds to the first. What was serious goes away by a new round, not by a new reader.
    Object.assign(now, { findings: [...(now.findings ?? []), ...d.findings], judged: [now.judged, d.by].filter(Boolean).join(', ') })
    save(name, loop, cwd)
    return show(loop)
  }
  if (command === 'end') {
    const top = best(loop)
    log('loops', { goal: loop.goal, branch, rounds: loop.rounds.length - 1, from: loop.rounds[0].score, to: top?.score ?? null, met: verdict(loop).why === 'the criteria are met', ...(loop.score && top?.n ? { score: loop.score, better: loop.better, repeat: loop.repeat, margin: Math.max(Math.abs(top.score) * (loop.gain ?? 0) / 100, loop.rounds[0].spread ?? 0, top.spread ?? 0) } : {}), ...(loop.score && top?.n ? { helped: top.note, because: top.because, useless: loop.rounds.filter((r) => r.n && r !== top && !(r.score !== null && gained(r.score, loop.rounds[0].score, loop))).map((r) => r.note).slice(0, 5) } : { useless: loop.rounds.filter((r) => r.n && r !== top).map((r) => r.note).slice(0, 5) }), ...(loop.scope?.length ? { scope: loop.scope } : {}), minutes: Math.round((Date.now() - Date.parse(loop.rounds[0].at)) / 60_000) }, cwd)
    for (const r of loop.rounds) if (r !== top) git(['update-ref', '-d', `refs/ai-kit/loop/${slug(loop.branch)}/${r.n}`], { cwd, allowFail: true })
    save(name, null, cwd)
    return `${show(loop)}\nended`
  }
  throw new Error('commands: start, round, findings, show, end')
}
if (isMain(import.meta.url)) cli(main)
