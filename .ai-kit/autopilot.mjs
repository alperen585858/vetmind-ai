#!/usr/bin/env node
// The development cycle: choose a task, hand it out, judge the result, keep it or take it back, and go on
// with what that taught, inside limits the owner set ("autonomy" in .ai-kit/config.json) and confirmed once.
// It never pushes, merges or publishes. Everything is written down after every step, so that a new session
// or a compaction goes on where the last one stopped.
//   node .ai-kit/autopilot.mjs start [--mode discovery|assisted|autonomous] [--goal "..."] [--tasks 3]
//                                    [--say "Improve the interface for 3 hours"] or [--for 3h]: a run of that length [--awake]
//                                    [--minutes 60] [--lines 200] [--risk low] [--scope "src/**"] [--only <id,id>] [--kinds bug,performance]
//   node .ai-kit/autopilot.mjs next          the task (again, when one is open), DISCOVER, or STOP with the report
//   node .ai-kit/autopilot.mjs done <id> --did "approach" [--met "2: what you saw"] [--unchecked "3: why"]
//                                          judges the committed work; commits end with the line "Task: <id>"
//   node .ai-kit/autopilot.mjs block <id> --why "..." [--needs "what only the owner can give"]     skip <id> --why "..."   is not true
//                                          both take back what was done; --foreign a,b: files somebody else changed
//   node .ai-kit/autopilot.mjs status | report          halt | pause: the owner's brake, from any terminal; resume
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DEPENDENCIES, MANIFESTS, ROOT, config, git, isMain, isTest, needsAudit, readState, snapshot } from './lib.mjs'
import { backlog, basisOf, isLarge } from './backlog.mjs'
import { reading, readingText } from './context.mjs'
import { lacking } from './judgement.mjs'
import { decide, effortOf, factsOf, failuresAt, look, prompt, sideOf, specification, survey } from './discover.mjs'
import { kept } from './evaluate.mjs'
import { run as integrity } from './integrity.mjs'
import { barred, clock, describe, dismiss, lapsed, LEVEL, limitsOf, paused, sessions, START_FLAGS, stepsOf, worked } from './limits.mjs'
import { FOCUS, expected, least, reserve, wish } from './time.mjs'
import { keepState } from './loop.mjs'
import { signature } from './learn.mjs'
import { assign, main as evolve, report as evolution, tend, tuned } from './evolve.mjs'
import { lookBack, lookBackText } from './improve.mjs'
import { absorb, recall, recallText } from './experience.mjs'
import { lessons, used, wordsOf } from './memory.mjs'
import { skillsFor } from './skills.mjs'
import { status as research } from './research.mjs'
import { assess, beliefs, chosenOf, decisionOf, doubts, failed as rethink, instructions, open as deliberate, putAside } from './reason.mjs'
import { condense } from './run.mjs'
import { noGain, outcome, route, thoughtOf, unfinished } from './flow.mjs'
import { cancelAll, outOf } from './team.mjs'
import { wanted } from './roadmap.mjs'
import { cli, currentBranch, learningDir, load, log, options, ownersYes, readLog, runCheck, save, slug } from './state.mjs'
import { judgeCommand } from './hooks/guard.mjs'

const finished = (run, ...states) => run.tasks.filter((t) => states.includes(t.state))
const minutesOf = (run, now = Date.now()) => clock(run, { now }).active
/** Minutes for work: without the share of the closing. */
const roomOf = (run, now) => run.limits.maxMinutes - reserve(run.limits.maxMinutes) - minutesOf(run, now)
const hours = (n) => (n >= 90 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n} min`)
const linesOf = (run) => finished(run, 'done').reduce((n, t) => n + t.lines, 0)
/** Writes the state. A halt that came from another terminal meanwhile is not lost. */
const PAUSED = 'PAUSED by the owner. Stop here and say so; they go on with: node .ai-kit/autopilot.mjs resume'
const keep = (run) => { const now = load('autopilot'); if (now?.halted) run.halted = true; if ((now?.pauses?.length ?? 0) >= (run.pauses?.length ?? 0) && now?.pauses) run.pauses = now.pauses; save('autopilot', run) }

/** Why no further task is handed out, or null. Everything it looks at is measured or counted, not reported. */
export function brake(run, now = Date.now(), steps = stepsOf()) {
  const l = run.limits
  // What waits for the owner says nothing about the list, and the rest can go on.
  const last = run.tasks.filter((t) => !t.needs).slice(-l.maxFailures)
  if (run.halted) return 'the owner halted it'
  if (minutesOf(run, now) >= l.maxMinutes) return `the limit of ${l.maxMinutes} minutes is reached`
  if (lapsed(run, now)) return 'the yes of its start is too old: it was given for one sitting'
  if (roomOf(run, now) < least(l.maxMinutes)) return `${hours(l.maxMinutes - minutesOf(run, now))} are left, which belong to the closing`
  if (steps >= l.maxSteps) return `the limit of ${l.maxSteps} commands and edits is reached`
  if (finished(run, 'done').length >= l.maxTasks) return `the limit of ${l.maxTasks} tasks is reached`
  if (run.tasks.length >= l.maxTasks * 3) return `${run.tasks.length} tasks were tried`
  if (linesOf(run) >= l.maxLines) return `${linesOf(run)} lines changed, the limit is ${l.maxLines}: this is enough for one review`
  if (last.length === l.maxFailures && last.every((t) => t.state !== 'done')) return `${l.maxFailures} tasks in a row failed: the list or the limits need the owner`
  return null
}
/** Why this entry is not for this run, or null. room: minutes left for work, minutes: what it will probably take. */
export function ineligible(x, run, c = config(), attempts = readLog('attempts')) {
  const l = run.limits
  if (run.tasks.some((t) => t.id === x.id)) return 'was already worked on in this run'
  if (x.state === 'deferred') return `was put off by the owner${x.because ? `: ${x.because}` : ''}`
  if (x.state === 'blocked') return `is blocked: ${x.because ?? 'no reason given'}`
  const yes = run.accepted.includes(x.id)
  if (l.mode === 'discovery') return 'the mode is discovery'
  if (l.only && !l.only.includes(x.id)) return 'is not among the entries this run was started for'
  if (!yes && x.idea?.despite) return 'was answered before: whether it is taken up again is for the owner: accept'
  if (l.mode === 'assisted' && !yes) return 'waits for the owner: discover.mjs accept'
  // What the owner accepted by name needs no second permission for its kind and size, only for closed places.
  if (!yes) {
    if (!l.kinds.includes('*') && !l.kinds.includes(x.kind)) return `"${x.kind}" is not among the permitted kinds`
    if (LEVEL[x.risk] > LEVEL[l.maxRisk]) return `${x.risk} risk`
    if ((x.idea?.effort ?? 0) > l.maxEffort) return `effort ${x.idea.effort}: a decision this large is the owner's`
    if (x.idea && basisOf(x.idea) === 'speculative') return `rests on a bet that is for the owner: ${(x.idea.assumes ?? []).join('; ')}`
    const value = Math.min(x.score, x.plain ?? x.score)
    if (value < l.minScore) return `worth ${value}, below ${l.minScore}`
  }
  const { minutes } = expected(effortOf(x), attempts)
  if (minutes > roomOf(run)) return `needs about ${minutes} minutes, and ${Math.max(0, roomOf(run))} are left for work`
  for (const f of x.files) { const why = barred(f.replace(/^new:/, ''), l, c); if (why) return `${f.replace(/^new:/, '')}: ${why}` }
  for (const k of x.idea?.criteria ?? []) if (k.check && judgeCommand(k.check, { settings: c })) return `its check cannot run unattended: ${k.check}`
  return null
}
/**
 * The next entry, judged by what this run has seen: not everything from one side, less where something just
 * failed, more for what the owner named as the goal. What simplifies a place goes before what builds on it.
 */
export function pick(list, run, c = config()) {
  const attempts = readLog('attempts')
  const open = list.filter((x) => !ineligible(x, run, c, attempts))
  const sides = FOCUS[run.limits.focus]?.sides ?? []
  const goal = wordsOf(run.goal ?? '')
  // What the present milestone of an objective waits for goes before what is only good.
  const needed = wanted()
  const weight = (x) => x.score * 0.8 ** finished(run, 'done').filter((t) => t.side === sideOf(x.kind)).length
    * (finished(run, 'blocked', 'rejected').some((t) => t.files.some((f) => x.files.includes(f))) ? 0.5 : 1)
    * ([...wordsOf(`${x.title} ${x.idea?.problem ?? ''} ${x.files.join(' ')}`)].some((w) => goal.has(w)) ? 1.4 : 1)
    // What the owner's words are about goes first; a much better entry of another side still wins.
    * (sides.includes(sideOf(x.kind)) ? 1.8 : 1)
    * (needed.includes(x.id) ? 3 : 1)
    * ({ high: 4, low: 0.25 }[x.wanted] ?? 1)
    * (run.accepted.includes(x.id) ? 1000 : 1)
  const best = open.sort((a, b) => weight(b) - weight(a))[0] ?? null
  return (best?.first && open.find((x) => x.id === best.first)) || best
}

const dirty = () => { const out = []; const f = git(['status', '--porcelain', '-z', '-uall']).split('\0'); for (let i = 0; i < f.length; i++) if (f[i]) { out.push({ code: f[i].slice(0, 2), path: f[i].slice(3) }); if (/R|C/.test(f[i].slice(0, 2))) out.push({ code: ' D', path: f[++i] }) } return out }
/** The commits that say they belong to this task, newest first. Others are somebody else's and stay. */
const commitsOf = (t) => git(['log', '--format=%H', '-E', `--grep=^Task: ${t.id}$`, `${t.from}..HEAD`]).split('\n').filter(Boolean)
/** Commits since then that `known` does not know: somebody else's, forgotten, or under the name of another task. */
const strangers = (from, known) => git(['log', '--format=%H%x00%s%x00%b%x01', `${from}..HEAD`]).split('\x01').map((r) => r.trim().split('\0')).filter(([sha, , body]) => sha && !known(sha, body ?? '')).map(([sha, subject]) => ({ sha, subject, files: git(['show', '-m', '--first-parent', '--format=', '--name-only', '--no-renames', '-z', sha]).split('\0').filter(Boolean) }))
function changesOf(t) {
  const commits = commitsOf(t)
  const files = [...new Set(commits.flatMap((sha) => git(['show', '-m', '--first-parent', '--format=', '--name-only', '--no-renames', '-z', sha]).split('\0').filter(Boolean)))]
  const lines = files.length ? git(['diff', '--no-renames', '--numstat', t.from, 'HEAD', '--', ...files]).split('\n').filter(Boolean).reduce((n, row) => { const [a, b, path] = row.split('\t'); return n + (DEPENDENCIES.test(path) || isTest(path) ? 0 : (Number(a) || 0) + (Number(b) || 0)) }, 0) : 0
  return { commits, files, lines }
}
function dependenciesChanged(t, files) {
  const named = (ref, path) => { try { const p = JSON.parse(git(['show', `${ref}:${path}`], { allowFail: true }) || '{}'); return JSON.stringify([p.dependencies, p.devDependencies, p.peerDependencies, p.optionalDependencies]) } catch { return '' } }
  return files.filter((f) => MANIFESTS.test(f) || (DEPENDENCIES.test(f) && (!/(^|\/)package\.json$/.test(f) || named(t.from, f) !== named('HEAD', f))))
}
/** The project's own checks for the present content. Only a full pass counts; "partial" means nothing proves the change. */
function verify() {
  const before = snapshot()
  if (before.id && readState(`verify-${before.id}`)?.result === 'passed') return { ok: true, text: 'verified already', id: before.id }
  const began = Date.now()
  const r = spawnSync('node', ['.ai-kit/verify.mjs'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60_000 })
  worked(began)
  if (r.error?.code === 'ETIMEDOUT') return { ok: false, text: 'the checks did not end within 45 minutes: one of them hangs', id: before.id }
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
  return { ok: r.status === 0 && (!before.id || readState(`verify-${before.id}`)?.result === 'passed'), text: condense(output, false).text, id: before.id }
}
/**
 * Removes the work of one task and nothing else: its commits by a commit that reverses them, and its
 * uncommitted files after a copy of them was kept. @returns what is in the way, or null.
 */
function takeBack(run, t) {
  const open = dirty().filter((f) => !run.foreign.includes(f.path))
  const expected = new Set(t.files.map((f) => f.replace(/^new:/, '')))
  const unknown = open.filter((f) => !expected.has(f.path))
  if (unknown.length) return { again: true, why: `not committed, and not named by the task: ${unknown.map((f) => f.path).join(', ')}. Yours: commit them with "Task: ${t.id}", so that they can be taken back. Somebody else's: --foreign "${unknown.map((f) => f.path).join(',')}".` }
  if (open.length) {
    t.kept = keepState(`refs/ai-kit/tried/${t.id}`)
    for (const f of open) {
      if (!git(['ls-tree', 'HEAD', '--', f.path]).trim()) { git(['rm', '-q', '--cached', '--ignore-unmatch', '--', f.path]); rmSync(join(ROOT, f.path), { force: true }) } else git(['restore', '--source=HEAD', '--staged', '--worktree', '--', f.path])
    }
  }
  const commits = commitsOf(t)
  const head = git(['rev-parse', 'HEAD']).trim()
  if (commits.length) try { execFileSync('git', ['revert', '--no-edit', ...commits], { cwd: ROOT, stdio: 'pipe' }) } catch (error) {
    git(['revert', '--abort'], { allowFail: true })
    return { again: false, why: `the commits of ${t.id} could not be taken back (${commits.map((s) => s.slice(0, 8)).join(', ')}): ${String(error.stderr || error.message).trim().split('\n')[0]}` }
  }
  t.reverted = commits
  run.reversals = [...(run.reversals ?? []), ...git(['rev-list', `${head}..HEAD`]).split('\n').filter(Boolean)]
  return null
}

const numbered = (list) => new Map(list.map((text) => { const m = /^\s*(\d+)\s*[:.]\s*(\S[\s\S]*)$/.exec(text); if (!m) throw new Error(`"${text}": write the number of the criterion, a colon and what you saw`); return [Number(m[1]), m[2]] }))
/**
 * Judges the work of one task. `todo`: something has to be said or committed first, which is no failed
 * attempt. `failures`: what is wrong with the work.
 */
function evaluate(run, t, o) {
  const todo = []
  const failures = []
  const open = dirty().filter((f) => !run.foreign.includes(f.path)).map((f) => f.path)
  if (open.length) todo.push(`commit the rest (${open.slice(0, 8).join(', ')}), or name what somebody else changed: --foreign`)
  const { commits, files, lines } = changesOf(t)
  const others = strangers(t.from, (sha) => commits.includes(sha)).filter((x) => x.files.some((f) => !run.foreign.includes(f)))
  if (others.length) todo.push(`commits that are not of this task: ${others.map((x) => `${x.sha.slice(0, 8)} "${x.subject}" (${x.files.slice(0, 5).join(', ')})`).join('; ')}. Yours: give them the line "Task: ${t.id}", they are judged like the rest. Somebody else's: --foreign with their files; the report names them`)
  if (!commits.length) todo.push(`no commit since the task began ends with the line "Task: ${t.id}". If nothing had to be changed, "skip" it with the reason`)
  todo.push(...unfinished({ ...t, run: true }))
  if (t.attempts.at(-1)?.head === git(['rev-parse', 'HEAD']).trim()) todo.push('nothing was committed since the attempt that failed, so it would fail again')
  if (!o.did) todo.push('--did: the approach in one sentence, so that the next attempt or task can learn from it')
  const met = numbered(o.met)
  const unchecked = numbered(o.unchecked)
  for (const n of [...met.keys(), ...unchecked.keys()]) if (!t.criteria[n - 1]) todo.push(`there is no criterion ${n}`)
  // A command that passed before the work began says nothing about the work.
  t.criteria.forEach((k, i) => { if ((!k.check || k.before === 'passed') && !met.has(i + 1) && !unchecked.has(i + 1)) todo.push(`criterion ${i + 1} "${k.text}"${k.before === 'passed' ? ' (its check passed before you began, so it proves nothing alone)' : ''}: --met "${i + 1}: what you saw", or --unchecked "${i + 1}: why"`) })
  if (t.success && !o.useful) todo.push(`--useful: this was to be worth it when "${t.success}". What did you see of that? If it shows only later: --useful "later: when and where"`)
  if (todo.length) return { todo, failures, files, lines }
  const closed = files.map((f) => [f, barred(f, run.limits)]).filter(([, why]) => why)
  if (closed.length) failures.push(`changes what it must not: ${closed.map(([f, why]) => `${f} (${why})`).join('; ')}`)
  const packages = dependenciesChanged(t, files)
  if (packages.length) failures.push(`changes dependencies: ${packages.join(', ')}`)
  if (linesOf(run) + lines > run.limits.maxLines) failures.push(`${lines} changed lines; ${run.limits.maxLines - linesOf(run)} were left`)
  const useless = noGain(t)
  if (useless) failures.push(`criterion "${t.title}": ${useless}`)
  const gate = integrity({ base: t.from })
  failures.push(...gate.blockers, ...gate.weakened.map((w) => `weakens a check: ${w}`))
  const criteria = t.criteria.map((k, i) => {
    const said = met.get(i + 1)
    if (k.check && !failures.length) {
      const r = runCheck(k.check)
      if (!r.ok) { failures.push(`criterion ${i + 1} "${k.text}": ${k.check} fails\n${condense(r.output, false).text}`); return { ...k, result: 'failed' } }
      if (k.before !== 'passed') return { ...k, result: 'proved', how: k.check }
    }
    return said ? { ...k, result: 'seen by the agent', how: said } : { ...k, result: 'not checked', how: unchecked.get(i + 1) ?? '' }
  })
  let checked = null
  if (!failures.length) { checked = verify(); if (!checked.ok) failures.push(`verify does not pass:\n${checked.text}`) }
  const planned = t.files.map((f) => f.replace(/^new:/, ''))
  const unexpected = files.filter((f) => !planned.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`)) && !isTest(f) && !/\.md$/.test(f))
  return { todo, failures, files, lines, criteria, unexpected, commits }
}

/** Minutes of work on a task, without pauses and silences. */
const spentOn = (run, t) => Math.max(0, clock({ started: t.started, pauses: run.pauses }).active)
function close(run, t, state, why) {
  t.state = state
  t.why = why
  t.ended = new Date().toISOString()
  run.open = null
  // A plan or loop made for this task would be in the way of the next one; an older one is the owner's.
  Object.assign(t, outcome(t))
  const plan = load(`plans/${slug(run.branch)}`)
  if (plan?.started > t.started) { if (state !== 'done' || outOf(plan).length) cancelAll(`plans/${slug(run.branch)}`, `the task was closed: ${state}`) }
  for (const name of [`plans/${slug(run.branch)}`, `loops/${slug(run.branch)}`]) { const x = load(name); if (x && (x.started ?? x.rounds?.[0]?.at) > t.started) save(name, null) }
  if (state !== 'done') putAside(t.id)
  decide(t.id, { done: 'done', rejected: 'dismissed', blocked: 'blocked' }[state], why, [t], state === 'done' ? 'run' : undefined)
  // For this backlog, for the next attempt, and for a later phase that learns from all of them.
  const record = { id: t.id, title: t.title, kind: t.kind, files: t.files, state, why, tries: t.attempts.map(({ did, failed, type }) => ({ did, failed, type })), lines: t.lines, effort: t.effort, ...(t.expected ? { expected: t.expected } : {}), ...(t.needs ? { needs: t.needs } : {}), ...(t.idea ? { idea: true, large: !!t.large } : {}), ...(t.missing ? { missing: t.missing } : {}), ...(t.useful ? { useful: t.useful } : {}), minutes: spentOn(run, t), commits: t.commits, lessons: t.lessons, skills: t.skills, ...(t.team ? { team: t.team } : {}), ...(t.plan ? { plan: t.plan } : {}), ...(t.measured ? { measured: t.measured } : {}), ...kept(), ...thoughtOf(t.id) }
  const [was, known] = [readLog('attempts'), lessons()]
  log('attempts', record)
  try { t.learned = absorb().filter((r) => r.did !== 'refused').map((r) => r.text) } catch (error) { t.learned = [`nothing was learned: ${error.message}`] }
  // Looking back and what follows from it is a help, so a fault in it must not cost the result.
  try { t.learned = [...t.learned, ...lookBackText(lookBack(record, was, known)).map((l) => `${t.title}: ${l}`), ...tend()] } catch (error) { t.learned.push(`the way of working was not looked at: ${error.message}`) }
}
/**
 * What Claude Code wrote down about this session's answers. Its format is not documented and helpers are not in
 * it, so it is reported when it is there, and no limit hangs on it.
 */
export function tokensOf(run, transcripts = sessions().map((s) => s.transcript)) {
  const seen = new Map()
  for (const path of transcripts) if (path && existsSync(path)) for (const l of readFileSync(path, 'utf8').split('\n')) {
    try { const r = JSON.parse(l); if (r.type === 'assistant' && r.message?.usage && Date.parse(r.timestamp) >= Date.parse(run.started)) seen.set(r.message.id, r.message.usage.output_tokens) } catch { /* not a message */ }
  }
  const sum = [...seen.values()].reduce((n, x) => n + (Number(x) || 0), 0)
  return sum ? `Tokens written, from the session's own log: ${sum}, without helper agents. Measured, not limited.` : 'Tokens: not measured.'
}
const row = (t) => `${t.state.padEnd(8)} ${t.id} ${t.title}${t.why ? ` - ${t.why}` : ''}`
/** Views that were photographed before and after since the run began. */
function pictures(run) {
  const work = load('views', {})?.work?.[run.branch] ?? {}
  return Object.values(work).filter((v) => v.before?.shot && v.after?.shot && v.after.at >= run.started).map((v) => `${v.view} at ${v.width}: ${v.before.shot.path} -> ${v.after.shot.path}`)
}
/** What the best open entries have in common, in the words a run is started with. */
function nextWish(rest) {
  const worth = {}
  for (const x of rest.slice(0, 8)) worth[sideOf(x.kind) ?? 'product'] = (worth[sideOf(x.kind) ?? 'product'] ?? 0) + x.score
  const side = Object.entries(worth).sort((a, b) => b[1] - a[1])[0][0]
  const attempts = readLog('attempts')
  const minutes = rest.filter((x) => (sideOf(x.kind) ?? 'product') === side).slice(0, 4).reduce((n, x) => n + expected(effortOf(x), attempts).minutes, 0)
  const about = { product: 'Discover and implement valuable features', experience: 'Improve the user interface', innovation: 'Discover and implement valuable features', architecture: 'Simplify the architecture', performance: 'Improve the performance', reliability: 'Improve the reliability', simplification: 'Simplify this project' }[side]
  return `${about} for ${Math.max(1, Math.ceil(minutes / 60))} hour${minutes > 60 ? 's' : ''}`
}
/** Only on a Mac, only when it was asked for, and it ends by itself with the time of the run. */
function stayAwake(minutes) {
  if (process.platform !== 'darwin') return null
  const p = spawn('caffeinate', ['-i', '-t', String((minutes + 30) * 60)], { detached: true, stdio: 'ignore' })
  p.on('error', () => {})
  p.unref()
  return p.pid ?? null
}
/** The number may belong to somebody else by now. */
function sleepAgain(run) { if (run.awake && /caffeinate -i -t/.test(spawnSync('ps', ['-p', String(run.awake), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '')) try { process.kill(run.awake) } catch { /* it has ended */ } }
/** Closes the run. @returns the report, which is also kept. */
/** A help for the owner: what goes wrong in it must not cost the report. */
const evolving = () => { try { return evolution() } catch (error) { return [`not looked at: ${error.message}`] } }
function finish(run, stop, code = 1) {
  const s = survey({ until: run.from })
  const l = run.limits
  const open = run.tasks.find((t) => t.id === run.open)
  const unproved = finished(run, 'done').flatMap((t) => t.criteria.filter((k) => k.result !== 'proved').map((k) => `${t.id} "${k.text}": ${k.result}${k.how ? `, ${k.how}` : ''}`))
  const rest = s.list.filter((x) => !run.tasks.some((t) => t.id === x.id) && !['blocked', 'deferred'].includes(x.state))
  const next = rest[0]
  const within = rest.find((x) => !ineligible(x, run))
  const now = snapshot()
  const judged = new Set([...(run.reversals ?? []), ...run.tasks.flatMap((t) => [...(t.commits ?? []), ...(t.reverted ?? [])]), ...(open ? commitsOf(open) : [])])
  const part = (name, list) => (list.length ? `${name}:\n${list.map((x) => `- ${x}`).join('\n')}` : '')
  const text = [
    `STOP: ${stop}`,
    `${l.mode} on ${run.branch}${run.goal ? `, goal: ${run.goal}` : ''}. Worked ${hours(minutesOf(run))} of ${hours(l.maxMinutes)}${clock(run).wall - minutesOf(run) > 5 ? ` (${hours(clock(run).wall)} by the clock; the rest was paused or nobody worked)` : ''}. Used: ${stepsOf()} of ${l.maxSteps} commands and edits, ${finished(run, 'done').length} of ${l.maxTasks} tasks, ${linesOf(run)} of ${l.maxLines} lines (tests not counted).`,
    tokensOf(run),
    part('Tasks', run.tasks.map((t) => `${row(t)}${t.expected ? ` (${t.ended ? `${spentOn({ ...run, pauses: [...(run.pauses ?? []), { from: t.ended }] }, t)} min` : 'open'}, expected ${t.expected})` : ''}`)),
    part('Waits for you', run.tasks.filter((t) => t.needs).map((t) => `${t.id} ${t.title}: ${t.needs}`)),
    part('Pictures before and after', pictures(run)),
    part('Commits that belong to no task and were not judged', strangers(run.from, (sha) => judged.has(sha)).map((x) => `${x.sha.slice(0, 8)} ${x.subject}: ${x.files.slice(0, 6).map((f) => (barred(f, l) ? `${f} (closed to the run: ${barred(f, l)})` : f)).join(', ')}`)),
    part('Files the run called somebody else\'s', run.foreign.map((f) => (barred(f, l) ? `${f} (closed to the run: ${barred(f, l)})` : f))),
    part('Shared out', run.tasks.filter((t) => t.team?.handed || t.team?.failed).map((t) => `${t.id}: ${t.team.handed} step(s) by agents, ${t.team.failed} attempt(s) failed, ${t.team.conflicts} did not fit together`)),
    part('Measured', finished(run, 'done').filter((t) => t.measured).map((t) => `${t.id}: ${t.measured.goal}, ${t.measured.from ?? 'judged by a reader'}${t.measured.to === null ? '' : ` -> ${t.measured.to}`} in ${t.measured.rounds} round(s)`)),
    part('Failed approaches', run.tasks.flatMap((t) => t.attempts.filter((a) => a.failed).map((a) => `${t.id}: ${a.did} -> ${a.failed}`))),
    part('Accepted without a command that proves it', unproved),
    part('Rests on something nobody proved', finished(run, 'done').flatMap((t) => doubts(decisionOf(t.id)).map((a) => `${t.id}: ${a.text}${a.then ? ` (${a.then})` : ''}`))),
    part('Kept although an objection stands', finished(run, 'done').flatMap((t) => { const d = decisionOf(t.id)?.settled?.despite; return d ? [`${t.id}: ${d}`] : [] })),
    part('What it was good for', finished(run, 'done').filter((t) => t.success).map((t) => `${t.id}: ${t.useful?.seen ? `seen: ${t.useful.text}` : `NOT KNOWN YET (${t.useful?.text ?? '-'}); worth it when: ${t.success}`}`)),
    part('Learned', [...new Set(run.tasks.flatMap((t) => t.learned ?? []))]),
    part('The way of working', evolving()),
    part('Also worth doing', rest.slice(1, 4).map((x) => `${x.id} ${x.title} (${x.score}, ${x.risk} risk)`)),
    part('Changed beyond the places the task named', finished(run, 'done').flatMap((t) => (t.unexpected ?? []).map((f) => `${t.id}: ${f}`))),
    open ? `Left open, with its changes: ${open.id} ${open.title}` : '',
    l.mode === 'discovery' ? part('Best entries', rest.slice(0, 5).map((x) => `${x.id} ${x.title} (${x.score}, ${x.risk} risk)`)) : '',
    next ? `Recommended next: ${next.id} ${next.title}${ineligible(next, run) ? ` - for you to decide, because for a run it ${/^(is|was|waits)/.test(ineligible(next, run)) ? '' : 'is out of bounds: '}${ineligible(next, run)}${within ? `. Within the same limits: ${within.id} ${within.title}` : ''}` : ''}` : 'Recommended next: look again when something has changed',
    next ? `Next session, if you want one: /improve ${nextWish(rest)}` : '',
    l.mode === 'discovery' ? '' : `Checks on the present content: ${!now.id ? 'nothing to check' : readState(`verify-${now.id}`)?.result ?? 'NOT RUN'}${needsAudit(now.risk) ? `; the branch is ${now.risk.level} risk and needs the auditor before a merge` : ''}`,
    git(['log', '--oneline', `${run.from}..HEAD`]).trim(),
    'Nothing was pushed, merged or published; that is the owner\'s decision.',
  ].filter(Boolean).join('\n')
  save('autopilot-last', { ...run, stop, ended: new Date().toISOString(), minutes: Math.round(minutesOf(run)), recommended: next?.id ?? null, report: text })
  log('autopilot', { mode: l.mode, stop, minutes: minutesOf(run), lines: linesOf(run), done: finished(run, 'done').length, blocked: finished(run, 'blocked').length, rejected: finished(run, 'rejected').length })
  save('autopilot', null)
  dismiss()
  sleepAgain(run)
  return { text, code }
}

/** What kind of failure it was, counted from what the judgement found, and what that usually means. */
const FAILURES = [
  ['limit', /^changes what it must not/, 'The approach needs a place this run may not touch. Reach the goal without it, or block: that is for the owner.'],
  ['dependency', /^changes dependencies/, 'Use what is installed or the platform itself, or block.'],
  ['size', /changed lines; -?\d+ were left/, 'Do less: the smallest part that is useful alone.'],
  ['gate', /^weakens a check/, 'The check stays as it was. If it is wrong, show that and block.'],
  ['criterion', /^criterion/, 'The change does not reach the goal yet, or the cause is another one. See what really happens before you change more.'],
  ['checks', /^verify/, 'Something that worked is broken. Find out who relies on it before you repair the place where it shows.'],
]
export const failureOf = (text) => { const [type, , advice] = FAILURES.find(([, re]) => re.test(text)) ?? ['other', null, 'Read what was printed before you change anything.']; return { type, advice } }
/** Of verify's output, the line that names the failing test says more than "FAIL" and the name of the check. */
export function nameOf(failure) {
  const inner = failure.replace(/^FAIL {2}.*\n/gm, '')
  return signature('judged', /\bnot ok\b|✖|\w+Error\b/.test(inner) ? inner : failure).replace(/^judged: /, '')
}
/** For work of some size: where to begin reading, by the words of the task. */
const readFirst = (t, x, c) => { try { const r = reading(`${t.title} ${x.idea?.problem ?? ''}`, { c, seeds: t.files.filter((f) => !f.startsWith('new:')) }); return r.read.length ? readingText(r) : '' } catch { return '' } }
const consider = (t, x, s) => { const a = assess(factsOf(x, s)); return deliberate({ key: t.id, question: t.title, files: t.files, tried: failuresAt(x).filter((y) => y.id !== t.id).flatMap((y) => y.tries.filter((z) => z.failed)).slice(-6), ...a }) }
function handOut(run, t, x, given) {
  const s = { ...given, c: tuned(t, ROOT, given.c).c }
  const l = run.limits
  const known = lessons().filter((y) => t.lessons?.includes(y.id))
  const believed = beliefs(t.files, t.id).filter((a) => !known.some((y) => y.lesson.endsWith(a.text))).slice(-5)
  const tried = readLog('attempts').filter((a) => a.state !== 'done' && (a.id === t.id || a.files?.some((f) => t.files.includes(f)))).slice(-4)
  return [
    `# Run on ${run.branch}: task ${run.tasks.length}, ${l.maxTasks - finished(run, 'done').length} of ${l.maxTasks} left, ${Math.max(0, roomOf(run))} minutes for work, ${l.maxLines - linesOf(run)} lines. This one should take about ${t.expected ?? '?'} minutes`,
    run.goal ? `Goal of the run: ${run.goal}` : '',
    run.tasks.length > 1 ? `So far:\n${run.tasks.slice(0, -1).map((y) => `- ${row(y)}${y.attempts.at(-1)?.did ? ` (${y.attempts.at(-1).did})` : ''}`).join('\n')}` : '',
    tried.length ? `Tried here before and failed, so take another way:\n${tried.flatMap((a) => (a.tries?.length ? a.tries.map((y) => `- ${a.title}: ${y.did} -> ${y.failed}`) : [`- ${a.title}: ${a.why}`])).join('\n')}` : '',
    t.attempts.length ? `This task, earlier attempts:\n${t.attempts.map((a) => `- ${a.did} -> ${a.failed}`).join('\n')}` : '',
    commitsOf(t).length ? `Already committed for it: ${commitsOf(t).map((c) => c.slice(0, 8)).join(', ')}` : '',
    believed.length ? `Said about these places before. Only "verified" is a fact:\n${believed.map((a) => `- ${a.state}: ${a.text}`).join('\n')}` : '',
    prompt(x, { ...s, run: true }),
    t.effort >= 3 ? readFirst(t, x, given.c) : '',
    `# Think first\n${[instructions(decisionOf(t.id) ?? consider(t, x, s)), ...route(factsOf(x, s), decisionOf(t.id)?.level)].join('\n')}`,
    `# To finish\nCommit the work with the last line "Task: ${t.id}", then:\n\`node .ai-kit/autopilot.mjs done ${t.id} --did "<the approach in one sentence>"${t.criteria.map((k, i) => (!k.check || k.before === 'passed' ? ` --met "${i + 1}: <what you saw>"` : '')).join('')}${t.success ? ' --useful "<what you saw of the success named above, or later: when>"' : ''}\`\nIt runs the checks and prints the next task.${t.lessons?.length ? ' A lesson that helped or led you astray: --helped <id>, --misled <id>.' : ''} Skills you used: --skills a,b. If this text did not say something you had to find out: --missing "places: ..." (or context, evidence, limits, criteria, aim); the next texts are written better for it. Cannot be done within the limits: \`block ${t.id} --why\`. That is no failure; a forced change is.`,
  ].filter(Boolean).join('\n\n')
}
/** The step after every step: hand out a task, ask for a look at the project, or stop. */
function advance(run) {
  const stop = brake(run)
  if (stop) return finish(run, stop, run.halted ? 1 : 0)
  if (run.limits.mode !== 'discovery') {
    // What fails now was broken before the next task; blaming the task for it would be wrong.
    const now = verify()
    // The owner may have stopped or paused it while the checks ran.
    keep(run)
    if (run.halted) return finish(run, 'the owner halted it', 1)
    if (paused(run)) return { text: PAUSED, code: 1 }
    if (!now.ok) return finish(run, `the present state does not pass verify, before any new task:\n${now.text}`)
  }
  if (run.limits.focus === 'self') return ownWork(run)
  const s = survey({ until: run.from })
  const x = pick(s.list, run, s.c)
  if (x) {
    const t = { id: x.id, title: x.title, kind: x.kind, side: sideOf(x.kind), files: x.files, risk: x.risk, effort: factsOf(x, s).effort, expected: expected(effortOf(x), readLog('attempts')).minutes, idea: !!x.idea, large: isLarge(x), success: x.idea?.success, notDoing: x.idea?.notDoing, score: x.score, state: 'open', from: git(['rev-parse', 'HEAD']).trim(), started: new Date().toISOString(), attempts: [], criteria: specification(x, s).acceptance.map((k) => ({ ...k, ...(k.check ? { before: runCheck(k.check).ok ? 'passed' : 'failed' } : {}) })) }
    run.tasks.push(t)
    run.open = t.id
    run.idle = 0
    // A run makes no reading list, so only the number of lessons can be tried here.
    const lessonsFor = (k) => specification(x, { ...s, c: k }).context.lessonIds
    t.lessons = lessonsFor(tuned(t, ROOT, s.c, undefined, (name, a, b) => name === 'memory.limit' && lessonsFor(a).length !== lessonsFor(b).length).c)
    used(t.lessons)
    consider(t, x, s)
    const facts = factsOf(x, s)
    t.trial = assign({ ...t, ...facts }, ROOT, undefined, (id) => skillsFor(facts, specification(x, s).thinking.level).some((k) => k.trial === id))
    keep(run)
    return { text: handOut(run, t, x, s) }
  }
  const { ideas, looked } = backlog()
  const seen = JSON.stringify([Object.keys(ideas).length, looked])
  // Nothing was handed in, not even an empty list: a new session or a compaction came in between. The same look again.
  const again = run.idle > 0 && seen === run.seen
  if (again && run.asked >= 3) return finish(run, 'the look was asked for three times and nothing was handed in', 0)
  if (!again && run.idle >= run.limits.maxLooks) return finish(run, run.limits.mode === 'discovery' ? 'the look is complete' : 'no meaningful improvement is left that this run may do', 0)
  if (run.limits.mode === 'assisted') return finish(run, 'no accepted entry is left', 0)
  run.asked = again ? run.asked + 1 : 1
  if (!again) run.idle++
  run.seen = seen
  keep(run)
  const best = s.list.filter((x) => !['deferred', 'blocked'].includes(x.state) && !run.tasks.some((t) => t.id === x.id))[0]
  return { text: `DISCOVER: ${again ? 'nothing was handed in for this look yet, so here it is again' : run.idle > 1 ? 'the last look brought nothing this run may do. Look from other sides' : 'the list has nothing for this run'}${run.goal ? `, with this goal in mind: ${run.goal}` : ''}. ${describe(run.limits)}. About ${Math.max(0, roomOf(run))} minutes are left for work: a look takes at most a sixth of them, and what cannot be finished in the rest goes on the list for later. Bring also what is worth doing and lies outside of it: that is for the owner. Do the look, hand in the result, also an empty one, then: node .ai-kit/autopilot.mjs next${best ? `\nThe best open entry was not taken: ${best.id} ${best.title} ${ineligible(best, run)}` : ''}\n\n${look(s, run.idle === 1 ? (FOCUS[run.limits.focus]?.sides ?? []).filter((side) => !s.c.discovery.never.includes(side)) : [])}` }
}
const said = (work) => { try { const r = work(); return typeof r === 'string' ? r : r?.text ?? '' } catch (error) { return `not looked at: ${error.message}` } }
/**
 * "Improve your own way of working": one look at what the records say, at most evolution.perRun candidates, and the end.
 * It changes no file. Values the owner allowed are tried by themselves in ordinary tasks; everything else waits for them.
 */
function ownWork(run) {
  const known = Object.keys(load('evolution', {})?.items ?? {}).length
  if (run.idle && known === run.seen) return finish(run, 'nothing more to improve that the records speak for', 0)
  if (run.idle >= run.limits.maxLooks) return finish(run, 'the look at the way of working is complete', 0)
  run.idle++
  run.seen = known
  keep(run)
  return { text: `IMPROVE THE WAY OF WORKING. No file of the project changes, and nothing you write is used before the owner agreed to a trial.\n\n${said(() => evolve(['backlog']))}\n\n${said(() => evolve(['engine']))}\n\nWhat it can do and what it asks itself:\n${said(() => research(undefined, undefined, { inRun: true }))}\n\nTake at most ${config().evolution.perRun} weaknesses that separate tasks speak for. For each: find the cause in those tasks, then \`node .ai-kit/evolve.mjs form <weakness>\` and \`draft\`, the smallest change that would have prevented it. No evidence, no candidate: an empty result is a good one. Then: node .ai-kit/autopilot.mjs next` }
}

export const status = (run) => [
  `${describe(run.limits)}`, run.goal ? `goal: ${run.goal}` : '',
  `on ${run.branch}, worked ${hours(minutesOf(run))} of ${hours(run.limits.maxMinutes)}${clock(run).last !== null ? `, last sign of work ${hours(clock(run).last)} ago` : ''}, ${linesOf(run)} of ${run.limits.maxLines} lines, ${stepsOf()} of ${run.limits.maxSteps} commands and edits${run.halted ? ', HALTED by the owner' : paused(run) ? ', PAUSED by the owner' : ''}`,
  ...run.tasks.map(row),
  run.halted ? 'go on with: node .ai-kit/autopilot.mjs report' : paused(run) ? 'go on with: node .ai-kit/autopilot.mjs resume' : `go on with: node .ai-kit/autopilot.mjs next${run.open ? ` (prints the open task ${run.open} again)` : ''}`,
].filter(Boolean).join('\n')

export function main(argv) {
  const [command, ...rest] = argv
  const o = options(rest, { many: ['met', 'unchecked'], flags: START_FLAGS })
  const id = o._[0]
  const run = load('autopilot')
  if (command === 'halt') { if (run) save('autopilot', { ...run, halted: true }); return run ? 'halted: no edit and no further task. "report" ends the run' : 'nothing is running' }
  if (command === 'start') {
    if (run) throw new Error(`a run is open on ${run.branch}: "next" goes on with it, "report" ends it`)
    const { met, unchecked, ...given } = o
    const limits = limitsOf(config().autonomy, given)
    const said = o.say === undefined ? null : wish(o.say, o.for)
    if (limits.focus === 'self') limits.mode = 'discovery'
    const branch = currentBranch()
    if (limits.mode !== 'discovery') {
      if (config().guard.mainBranches.includes(branch) || branch === 'detached') throw new Error('not on a main branch: create one for this run')
      if (dirty().length) throw new Error('commit or put away the present changes first, so that the run can be told apart')
    }
    if (limits.mode !== 'discovery') ownersYes('autopilot', 'start')
    const { decisions } = backlog()
    // Accepted during the run does not count: the yes has to come before it.
    const next = { version: 1, branch, from: git(['rev-parse', 'HEAD']).trim(), started: new Date().toISOString(), goal: o.goal ?? said?.goal ?? null, limits, pauses: [], awake: null, accepted: Object.keys(decisions).filter((k) => decisions[k].state === 'accepted'), tasks: [], open: null, idle: 0, foreign: [], halted: false }
    for (const f of ['autopilot-steps', 'autopilot-gaps']) rmSync(join(learningDir(), f), { force: true })
    if (o.awake) next.awake = stayAwake(limits.maxMinutes)
    save('autopilot', next)
    // No task yet: the guard sees who asks for a start, but not who gets the yes. Whoever says "next" is in the run.
    const closed = limits.focus === 'features' && !limits.kinds.includes('*') && !limits.kinds.some((k) => ['new feature', 'missing functionality', 'innovation'].includes(k)) ? '\nNew features will be found and written down, not built: "autonomy.kinds" does not name them. Entries you accept are built.' : ''
    const own = limits.focus === 'self' ? '\nIt only looks, because the words are taken to mean how the AI itself works, and a run never changes its own rules. If the product was meant: "report", then start again and name the part of the product.' : ''
    return `started. ${describe(limits)}${closed}${own}${limits.timed && limits.mode === 'discovery' && limits.focus !== 'self' && o.mode === undefined ? '\nThe settings allow a run only to look and to write tasks. To let it build: "autonomy": {"mode": "autonomous"} in .ai-kit/config.json, once, by the owner.' : ''}${limits.timed && !o.awake ? '\nA computer that sleeps works on nothing: keep it awake, on a Mac with --awake.' : ''}\nFirst task: node .ai-kit/autopilot.mjs next`
  }
  if (!run) {
    const last = load('autopilot-last')
    if (['status', 'report'].includes(command) && last) return `no run is open. The last one ended ${new Date(last.ended).toLocaleString('sv')}:\n${last.report}`
    throw new Error('no run is open')
  }
  if (command === 'status') return status(run)
  if (command === 'pause') {
    if (!paused(run)) save('autopilot', { ...run, pauses: [...(run.pauses ?? []), { from: new Date().toISOString() }] })
    return 'paused: no edit and no further task, and the time stands still. "resume" goes on'
  }
  if (command === 'resume') {
    if (!paused(run)) return 'the run is not paused'
    ownersYes('autopilot', 'resume')
    save('autopilot', { ...run, pauses: run.pauses.map((p) => (p.to ? p : { ...p, to: new Date().toISOString() })) })
    return 'goes on with: node .ai-kit/autopilot.mjs next'
  }
  if (command === 'report') return finish(run, run.halted ? 'the owner halted it' : 'ended by "report"', 0)
  if (run.limits.mode !== 'discovery' && run.branch !== currentBranch()) throw new Error(`the run belongs to ${run.branch}`)
  if (o.foreign) { run.foreign = [...new Set([...run.foreign, ...o.foreign.split(',').map((f) => f.trim())])]; keep(run) }
  if (paused(run)) return { text: PAUSED, code: 1 }
  const t = run.tasks.find((x) => x.id === run.open)
  if (t && o.missing !== undefined) t.missing = lacking(o.missing)
  if (command === 'next') {
    if (!t) return advance(run)
    if (run.halted) return finish(run, 'the owner halted it')
    const s = survey({ until: run.from })
    // The entry may look outdated once half of the work is there; the task stays what it was.
    const x = s.list.find((y) => y.id === t.id) ?? s.outdated.find((y) => y.id === t.id)
    if (x) return handOut(run, t, { risk: t.risk, score: t.score, ...x }, s)
    return `Task ${t.id} is open: ${t.title}. What was found is gone, so the work seems to be there.\n${t.criteria.map((k, i) => `${i + 1}. ${k.text}`).join('\n')}\nFinish it with "done ${t.id}".`
  }
  if (!['done', 'skip', 'block'].includes(command)) throw new Error('commands: start, next, done, skip, block, status, report, pause, resume, halt')
  if (!t || id !== t.id) throw new Error(`the open task is ${run.open ?? 'none: "next"'}`)
  const after = (said) => { keep(run); const n = advance(run); return { ...n, text: `${said}\n\n${n.text}` } }
  const giveUp = (state, why) => {
    const obstacle = takeBack(run, t)
    if (obstacle?.again) { keep(run); return { text: `not yet: ${obstacle.why}`, code: 1 } }
    close(run, t, state, obstacle ? `${why} (${obstacle.why})` : why)
    if (obstacle) { keep(run); return finish(run, obstacle.why) }
    return after(`${state}: ${t.title}${t.reverted.length ? `; ${t.reverted.length} commit(s) taken back` : ''}${t.kept ? `; uncommitted work kept as ${t.kept.slice(0, 12)}` : ''}`)
  }
  if (command !== 'done') {
    if (!o.why) throw new Error('--why: the next task and the next survey learn from it')
    if (o.needs && command === 'block') t.needs = o.needs.slice(0, 300)
    return giveUp(command === 'skip' ? 'rejected' : 'blocked', o.why)
  }
  const names = (text) => (text ?? '').split(',').map((n) => n.trim()).filter(Boolean)
  for (const [what, ids] of [['helped', names(o.helped)], ['misled', names(o.misled)]]) {
    const strange = ids.filter((i) => !t.lessons?.includes(i))
    if (strange.length) throw new Error(`--${what}: this task was not given ${strange.join(', ')}`)
    const news = ids.filter((i) => !t.judged?.includes(i))
    used(news, what)
    t.judged = [...(t.judged ?? []), ...news]
  }
  const r = evaluate(run, t, o)
  if (r.todo.length) { keep(run); return { text: `not judged yet:\n${r.todo.map((x) => `- ${x}`).join('\n')}`, code: 1 } }
  if (!r.failures.length) {
    t.attempts.push({ at: new Date().toISOString(), did: o.did })
    Object.assign(t, { ...(o.useful ? { useful: { seen: !/^\s*later\b/i.test(o.useful), text: o.useful.slice(0, 300) } } : {}), skills: names(o.skills), lines: r.lines, criteria: r.criteria, unexpected: r.unexpected, commits: r.commits })
    close(run, t, 'done')
    return after(`KEPT: ${t.title}. ${r.criteria.map((k, i) => `${i + 1}: ${k.result}`).join(', ')}; verify passed${r.unexpected.length ? `; also changed ${r.unexpected.join(', ')}` : ''}`)
  }
  const failed = nameOf(r.failures[0])
  const { type, advice } = failureOf(r.failures[0])
  t.attempts.push({ at: new Date().toISOString(), did: o.did, failed, type, head: git(['rev-parse', 'HEAD']).trim() })
  const before = recall({ id: t.id, files: t.files, kind: t.kind, failed, type })
  const thought = rethink(t.id, { did: o.did, failed, type, before })
  const left = run.limits.maxAttempts - t.attempts.length
  const text = `NOT ACCEPTED:\n${r.failures.map((f) => `- ${f}`).join('\n')}`
  // One task must not eat the hours of the others.
  const spent = spentOn(run, t)
  const eaten = t.expected && spent > Math.max(30, t.expected * 3)
  if (left > 0 && !eaten && minutesOf(run) < run.limits.maxMinutes && !run.halted) { keep(run); return { text: `${text}\n\nREVISE: ${left} attempt(s) left. ${advice} The check is not touched. If the goal cannot be reached: "block".${before ? `\n\n${recallText(before)}` : ''}${thought ? `\n\n${instructions(thought)}\n\nThen change, commit, and "done" again.` : ''}`, code: 1 } }
  const ended = giveUp('blocked', `${t.attempts.length} attempt(s) failed${eaten && left > 0 ? ` in ${spent} minutes, where ${t.expected} were expected` : ''}, last: ${failed}`)
  return { ...ended, text: `${text}\n\n${ended.text}` }
}
if (isMain(import.meta.url)) cli(main)
