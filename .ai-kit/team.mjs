#!/usr/bin/env node
// Does this plan need more than one agent, and if so: who gets what, when, and what comes of it? Works on the plan
// of this branch (plan.mjs), which is the only record; there is no second list of tasks. One agent is the normal case.
//   node .ai-kit/team.mjs size                  alone or together, with the numbers behind it
//   node .ai-kit/team.mjs next                  what you do yourself, what can be handed out, what waits and for whom
//   node .ai-kit/team.mjs hand <step> [--different "..."]   a checkout for it and the words for its agent
//   node .ai-kit/team.mjs collect <step> <file|->  [--tokens <number>]   judges the result, joins it with the rest
//   node .ai-kit/team.mjs cancel <step> --why "..."    no longer needed; what was made is kept aside
//   node .ai-kit/team.mjs status [--json] | record     who works on what | how handed-out steps went so far
// The session that holds the plan is the coordinator. Agents start no agents and cannot run these commands: the
// guard hook sees to that, and to the files each of them may edit.
import { existsSync, readFileSync, symlinkSync, appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { badSource } from './case.mjs'
import { tree } from './docs.mjs'
import { redact, run as integrity } from './integrity.mjs'
import { DEPENDENCIES, MANIFESTS, ROOT, classify, config, git, globPattern, isGate, isMain, isPrivate, isTest, matches } from './lib.mjs'
import { agentsUsed, barred, overdue, startOf, teamBranch } from './limits.mjs'
import { keepState } from './loop.mjs'
import { relation } from './memory.mjs'
import { median } from './compare.mjs'
import { sharing } from './learn.mjs'
import { history as commits, quality } from './quality.mjs'
import { alike, assess } from './reason.mjs'
import { agentFor, brief, modelFor, readsOnly, roleOf } from './roles.mjs'
import { condense } from './run.mjs'
import { cli, currentBranch, load, locked, log, options, readLog, runCheck, save, shortId, slug } from './state.mjs'

const paths = (s) => (s.files ?? []).map((f) => f.replace(/^new:/, ''))
/** Estimates from the effort written into the plan: units to compare with each other, not minutes. */
const UNITS = [1, 2, 4, 8, 16]
const unitsOf = (s) => UNITS[Math.min(5, Math.max(1, s.effort ?? 2)) - 1]
/**
 * What handing out costs, in units and tokens, from one comparison of four plans done both ways (ROADMAP.md, "Alone
 * against together"): reading in hardly showed in time and was most of the tokens. TOKENS is replaced by this project's
 * own numbers as soon as enough were reported; `slips`, steps that had to be repaired, starts at one of ten.
 */
const READING = 0.5
const JOINING = 0.5
const TOKENS = { agent: 52_000, unit: 6_300 }
export const URGENCY = ['low', 'normal', 'high']

const fixed = (g) => g.replace(/\/$/, '').split('/').slice(0, g.split('/').findIndex((x) => /[*?{]/.test(x)) >= 0 ? g.split('/').findIndex((x) => /[*?{]/.test(x)) : undefined).join('/')
/** Whether two places can be the same file. When two patterns leave it open, the answer is yes. */
export function overlap(a, b) {
  const [x, y] = [a.replace(/\/$/, ''), b.replace(/\/$/, '')]
  const [gx, gy] = [/[*?{]/.test(x), /[*?{]/.test(y)]
  if (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)) return true
  if (gx && !gy) return globPattern(x).test(y) || fixed(x).startsWith(`${y}/`)
  if (gy && !gx) return globPattern(y).test(x) || fixed(y).startsWith(`${x}/`)
  if (!gx) return false
  const [p, q] = [fixed(x), fixed(y)]
  return p === q || !p || !q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`)
}
const covers = (s, file) => paths(s).some((g) => file === g || file.startsWith(`${g.replace(/\/$/, '')}/`) || matches(file, [g]))
/** What a step names, and every file that is in it: "src" is as risky as the riskiest file below it. */
function covered(s, f) {
  f.seen ??= new Map()
  const key = JSON.stringify(paths(s))
  if (!f.seen.has(key)) f.seen.set(key, [...new Set([...paths(s), ...f.repo.paths.filter((p) => covers(s, p))])])
  return f.seen.get(key)
}
const imports = (text, file) => { const stem = file.split('/').pop().replace(/\.\w+$/, ''); return new RegExp(`^.*\\b(import|require|from|include|use)\\b.*(?<![\\w-])${stem.replace(/[^\w]/g, '\\$&')}(?![\\w-])`, 'm').test(text) }

/** What the decisions below need to know about the project, read once. */
export function facts(cwd = ROOT, c = config()) {
  const repo = tree(cwd)
  const run = load('autopilot', null, cwd)
  return { repo, run, c, coupled: quality(repo, commits(cwd), { c }).coupled, pieces: readLog('pieces', cwd), experiments: readLog('experiments', cwd) }
}
/** Why two steps must not be worked on at the same time, or null. */
export function conflict(a, b, f) {
  const [x, y] = [paths(a), paths(b)]
  const same = x.find((p) => y.some((q) => overlap(p, q)))
  if (same) return `both change ${same}`
  const shared = (a.uses ?? []).find((u) => (b.uses ?? []).includes(u))
  if (shared) return `both use ${shared}`
  if (readsOnly(a, f.c) || readsOnly(b, f.c)) return null
  const pair = f.coupled.find((p) => (covers(a, p.a) && covers(b, p.b)) || (covers(a, p.b) && covers(b, p.a)))
  if (pair) return `${pair.a} and ${pair.b} usually change together`
  for (const [s, t] of [[x, y], [y, x]]) for (const p of s) for (const q of t) if (!/[*?{]/.test(p + q) && f.repo.paths.includes(p) && imports(f.repo.text(p), q)) return `${p} uses ${q}`
  return null
}
const levelOf = (files, c) => classify(files.map((path) => ({ path, status: 'M' })), 0, c)
export const riskOf = (s, f) => (paths(s).length ? levelOf(covered(s, f), f.c).level : 'low')
/** Files that every piece of work wants to write to have one writer: the coordinator. */
const central = (f, c) => [c.progressFile, c.memory.file].includes(f) || DEPENDENCIES.test(f) || MANIFESTS.test(f) || c.where.text.includes(f) || matches(f, c.guard.migrations) || /(^|\/)CHANGELOG\.md$/.test(f)
/** Why the coordinator does this step itself, or null when it can be handed out. */
export function stays(s, f) {
  const { c, run } = f
  if (s.here) return s.here
  if (readsOnly(s, c)) return roleOf(s, c) === 'independent auditor' ? 'the audit is of everything together: finish-batch' : (s.effort ?? 2) < 2 ? 'looked up faster than handed out' : null
  if (roleOf(s, c) === 'integration coordinator') return 'joining the results is yours'
  if (!paths(s).length) return 'it names no files, so nobody can keep others away from them'
  if (!s.check) return 'no command tells whether it is done'
  if ((s.effort ?? 2) < 2) return 'done faster than handed out'
  const all = covered(s, f)
  const mine = all.find((p) => central(p, c))
  if (mine) return `${mine} has one writer`
  const closed = all.find((p) => isPrivate(p, c) || isGate(p, c))
  if (closed) return `${closed} is not for a delegated agent`
  if (riskOf(s, f) === 'high') return `high risk: ${levelOf(all, c).reasons[0]}`
  if (run) for (const p of all) { const why = barred(p, run.limits, c); if (why) return `${p}: ${why}` }
  return null
}

/** Units from here to the end of the plan: what stands at the front of the longest way goes first. */
export function ranks(steps) {
  const out = {}
  const of = (s) => (out[s.id] ??= unitsOf(s) + Math.max(0, ...steps.filter((x) => (x.after ?? []).map(String).includes(String(s.id))).map(of)))
  steps.forEach(of)
  return out
}
export function criticalPath(steps) {
  const r = ranks(steps)
  const top = (list) => [...list].sort((a, b) => r[b.id] - r[a.id])[0]
  const way = []
  for (let s = top(steps); s; s = top(steps.filter((x) => (x.after ?? []).map(String).includes(String(s.id))))) way.push(s)
  return way
}
/** How long the open steps take with k agents beside the coordinator, in units, and which of them are handed out. Plays the plan through. */
export function duration(steps, k, f, reading = READING) {
  const r = ranks(steps)
  const left = [...steps].sort((a, b) => r[b.id] - r[a.id])
  const done = new Set()
  let running = []
  let now = 0
  let extra = 0
  const handed = []
  while (left.length || running.length) {
    for (const s of [...left]) {
      if (!(s.after ?? []).every((a) => done.has(String(a)) || !steps.some((x) => String(x.id) === String(a))) || running.some((x) => conflict(x.s, s, f))) continue
      const agent = !stays(s, f) && running.some((x) => !x.agent) && running.filter((x) => x.agent).length < k
      if (!agent && running.some((x) => !x.agent)) continue
      if (agent) { extra += JOINING; handed.push(s) }
      left.splice(left.indexOf(s), 1)
      running.push({ s, agent, end: now + unitsOf(s) + (agent ? reading : 0) })
    }
    now = Math.min(...running.map((x) => x.end))
    for (const x of running.filter((y) => y.end <= now)) done.add(String(x.s.id))
    running = running.filter((x) => x.end > now)
  }
  return { time: now + extra, handed }
}
/** Tokens one agent needs to read itself in: what was reported here, once five steps say so, or the measured start value. */
export function tokensPerAgent(pieces) {
  const said = pieces.filter((x) => x.tokens && !x.reads && x.result !== 'cancelled').slice(-20).map((x) => x.tokens - TOKENS.unit * unitsOf(x))
  return said.length < 5 ? TOKENS.agent : Math.max(5_000, median(said))
}
/** How often a handed-out step like this one has to be repaired by somebody. By role where there is enough to go by. */
export function slips(s, f) {
  const all = f.pieces.filter((x) => !x.reads && x.result !== 'cancelled')
  const same = all.filter((x) => x.role === roleOf(s, f.c))
  const seen = (same.length >= 5 ? same : all).slice(-20)
  const share = (1 + seen.filter((x) => x.result === 'failed').length) / (10 + seen.length)
  return Math.min(1, share * (riskOf(s, f) === 'low' ? 1 : 2))
}
/** What earlier work says against handing out. It only makes more careful; more agents need a controlled comparison. */
export function caution(f) {
  const last = f.experiments.filter((e) => e.kind === 'workflow' && /team/i.test(e.name)).at(-1)
  if (last?.verdict === 'worse') return { stop: `the experiment "${last.name}" found working together worse: ${last.why}` }
  const recent = f.pieces.filter((x) => !x.reads).slice(-12)
  const first = recent.filter((x) => x.result === 'accepted' && !x.tries).length
  return recent.length >= 3 && first / recent.length < 0.5 ? { reading: READING * 2, why: `only ${first} of the last ${recent.length} handed-out steps were right at the first try` } : { reading: READING }
}
/**
 * Alone or together, and why. Two different reasons to use more than one agent are kept apart. Speed: independent steps
 * at the same time, which has to be worth its tokens, and how much it is worth follows from who is waiting (`urgency`).
 * Quality: independent answers to an expensive question, see `opinions`; that has nothing to do with time.
 */
export function size(p, f) {
  const steps = p.steps.filter((s) => !s.finished)
  const alone = steps.reduce((n, s) => n + unitsOf(s), 0)
  const way = criticalPath(steps)
  const { maxAgents, minGain, maxTokens } = f.c.team
  const urgency = p.urgency ?? 'normal'
  const each = tokensPerAgent(f.pieces)
  const tokens = each + alone * TOKENS.unit
  const base = { agents: 0, alone, together: alone, tokens: { alone: tokens, together: tokens }, urgency, path: way.map((s) => s.id) }
  const care = caution(f)
  if (steps.length < 2) return { ...base, why: 'one step' }
  if (!maxAgents) return { ...base, why: 'team.maxAgents is 0' }
  if (care.stop) return { ...base, why: care.stop }
  if (!steps.some((s) => !stays(s, f))) return { ...base, why: `no step can be handed out: ${steps.slice(0, 4).map((s) => `${s.id}, ${stays(s, f)}`).join('; ')}` }
  const percent = (x) => Math.round(x * 100)
  const left = maxTokens ? maxTokens - f.pieces.filter((x) => p.started && x.at >= p.started).reduce((n, x) => n + (x.tokens ?? 0), 0) : Infinity
  let best = base
  let dear = null
  for (let k = 1; k <= maxAgents; k++) {
    const { time, handed } = duration(steps, k, f, care.reading)
    // What an agent gets wrong is repaired by the coordinator, after everything else.
    const again = handed.reduce((n, s) => n + slips(s, f) * unitsOf(s), 0)
    const together = Math.round((time + again) * 10) / 10
    const extra = Math.round(handed.length * each + again * TOKENS.unit)
    const gain = 1 - together / alone
    if (gain < minGain || together >= best.together * 0.9) continue
    const now = { ...base, agents: k, together, tokens: { alone: tokens, together: tokens + extra } }
    if (extra > left) dear ??= `about ${Math.round(extra / 1000)},000 more tokens, and team.maxTokens leaves ${Math.max(0, left)}`
    else if (gain * f.c.team.worth[urgency] < extra / tokens) dear ??= `about ${percent(gain)}% shorter for about ${percent(extra / tokens)}% more tokens is not worth it at urgency "${urgency}"`
    else best = now
  }
  if (best.agents) return { ...best, why: `about ${percent(1 - best.together / alone)}% shorter for about ${percent(best.tokens.together / tokens - 1)}% more tokens, urgency "${urgency}"${care.why ? `; ${care.why}` : ''}` }
  const pairs = steps.flatMap((a, i) => steps.slice(i + 1).map((b) => conflict(a, b, f)).filter(Boolean))
  return { ...best, why: `${dear ?? `handing out saves less than ${percent(minGain)}%: ${pairs.length ? pairs[0] : way.length > 1 && way.reduce((n, s) => n + unitsOf(s), 0) > alone * (1 - minGain) ? 'the steps need each other\'s results' : 'the steps are too small'}`}${care.why ? `; ${care.why}` : ''}` }
}
/**
 * Steps where a second mind is worth its tokens although nothing gets faster: a mistake is expensive or hard to take
 * back, or approaches failed there already. A large step alone is no such reason: it is thought through by one.
 */
export function opinions(p, f) {
  return p.steps.filter((s) => !s.finished).flatMap((s) => {
    const files = paths(s)
    const failed = (s.tries?.length ?? 0) + (s.failed ?? 0)
    const a = assess({ files, effort: s.effort ?? 2, risk: riskOf(s, f), requirements: 0, failures: failed }, f.c)
    return a.level === 'advanced' ? [{ s, why: a.why, ask: f.c.reasoning.maxAdvisers > 0 && (a.hard || failed >= 2) }] : []
  })
}

const isOut = (s) => s.work?.state === 'out'
const minutesOut = (s, now = Date.now()) => Math.round((now - Date.parse(s.work.at)) / 60_000)
/** Which steps go where at this moment. agents: how many may work beside the coordinator. */
export function schedule(p, f, agents) {
  const r = ranks(p.steps)
  const out = p.steps.filter(isOut)
  const open = p.steps.filter((s) => !s.finished && !isOut(s)).sort((a, b) => r[b.id] - r[a.id])
  const wait = []
  const ready = []
  for (const s of open) {
    const needs = (s.after ?? []).filter((a) => !p.steps.find((x) => String(x.id) === String(a)).finished)
    if (needs.length) { wait.push({ id: s.id, why: `needs ${needs.join(', ')}` }); continue }
    const with_ = [...out, ...ready].map((x) => [x, conflict(x, s, f)]).find(([, why]) => why)
    if (with_) wait.push({ id: s.id, why: `after ${with_[0].id}: ${with_[1]}` }); else ready.push(s)
  }
  // The coordinator takes what only it can do, or else what the rest waits for longest.
  const here = ready.find((s) => stays(s, f)) ?? ready[0] ?? null
  const hand = []
  for (const s of ready.filter((x) => x !== here)) {
    const why = stays(s, f)
    if (!why && out.length + hand.length < agents) hand.push(s); else wait.push({ id: s.id, why: why ? `yours, after ${here.id}: ${why}` : `${agents} agent(s) at a time` })
  }
  return { here, hand, wait, out }
}

const FAILS = {
  gate: { again: false, what: 'A check was weakened or a secret committed. Do it yourself.' },
  limit: { again: false, what: 'It needs a place no agent may change. Without it, or ask the owner.' },
  environment: { again: false, what: 'The checkout lacks something; another agent would lack it too. Do it here.' },
  conflict: { again: false, what: 'Whoever sees both sides joins them: you. The kept commits show what was meant.' },
  combination: { again: false, what: 'It works alone and not with the rest. Only you see the rest.' },
  scope: { again: true, what: 'It changed files that were not its own. Say why it must not. When it has to: revise the files of the step.' },
  nothing: { again: true, what: 'Nothing was made. The words were not clear enough: say what is missing.' },
  answer: { again: true, what: 'What it says has no place where it can be seen.' },
  blocked: { again: true, what: 'It says what was missing. Add that, or do it yourself; the same words again bring the same answer.' },
  check: { again: true, what: 'Find out why before anybody tries again. The same agent still knows its work.' },
}

const planOf = (cwd) => { const name = `plans/${slug(currentBranch(cwd))}`; return { name, p: load(name, null, cwd) } }
const stepOf = (p, id) => p.steps.find((x) => String(x.id) === String(id))
/** Changes the plan as it is at that moment, not as it was when the command began: others work on it too. */
function change(name, cwd, work) {
  return locked(name, cwd, () => {
    const p = load(name, null, cwd)
    if (!p) throw new Error('the plan is gone: it was finished or dropped meanwhile')
    const out = work(p)
    save(name, p, cwd)
    return out
  })
}
const clean = (cwd) => !git(['status', '--porcelain'], { cwd }).trim()
const read = (path) => { const raw = readFileSync(path === '-' ? 0 : path, 'utf8'); const m = /\{[\s\S]*\}/.exec(raw); try { return JSON.parse(m?.[0] ?? '') } catch { throw new Error('the result is not JSON. Ask the agent for the form at the end of its task') } }
const texts = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => redact(x).replace(/\s+/g, ' ').trim().slice(0, 300)).slice(0, 8)
/** A result as it is kept: short, without secrets, and only what was asked for. */
export const resultOf = (r) => ({ did: texts(r.did)[0] ?? '', decisions: texts(r.decisions), found: texts(r.found), uncertain: texts(r.uncertain), blocked: texts(r.blocked)[0] ?? null, evidence: (Array.isArray(r.evidence) ? r.evidence : []).filter((e) => texts(e?.text).length).slice(0, 12).map((e) => ({ text: texts(e.text)[0], source: texts(e.source)[0] ?? null })) })

/** Lines for this clone only, so that a checkout inside the project and its links are nobody's change. */
function ignore(cwd, line) {
  const file = join(resolve(cwd, git(['rev-parse', '--git-common-dir'], { cwd }).trim()), 'info', 'exclude')
  if (existsSync(file) && readFileSync(file, 'utf8').split('\n').includes(line)) return
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${existsSync(file) && !readFileSync(file, 'utf8').endsWith('\n') ? '\n' : ''}${line}\n`)
}
/** Where the work of a step will be. Written into the plan before anything is made, so that a crash leaves a trace. */
const place = (s, token, cwd) => ({ branch: teamBranch(currentBranch(cwd), s.id, token), folder: join(cwd, '.claude', 'worktrees', `${slug(String(s.id)).slice(0, 30)}-${token}`) })
function checkout({ branch, folder, base }, cwd, c) {
  ignore(cwd, '/.claude/worktrees/')
  git(['worktree', 'add', '--quiet', '-b', branch, folder, base], { cwd, timeout: 300_000 })
  for (const link of c.proofLinks) if (existsSync(join(cwd, link)) && !existsSync(join(folder, link))) {
    if (!git(['check-ignore', link], { cwd: folder, allowFail: true }).trim()) ignore(cwd, `/${link}`)
    mkdirSync(dirname(join(folder, link)), { recursive: true })
    symlinkSync(join(cwd, link), join(folder, link))
  }
}
/** Whether the checkout is really there. In an emptied folder git would answer for the project around it. */
const there = (w) => existsSync(join(w.folder, '.git'))
/** Takes the checkout of a step away. What was made stays under refs/ai-kit/tried, also when the folder is gone. */
function tidy(s, cwd, keep = true) {
  const w = s.work
  if (!w?.folder) return null
  const ref = `refs/ai-kit/tried/${slug(String(s.id)).slice(0, 30)}-${w.token}`
  let kept = null
  if (keep && there(w) && (!clean(w.folder) || git(['rev-parse', 'HEAD'], { cwd: w.folder }).trim() !== w.base)) { keepState(ref, w.folder); kept = ref }
  const tip = git(['rev-parse', '--verify', '--quiet', `refs/heads/${w.branch}`], { cwd, allowFail: true }).trim()
  if (keep && tip && tip !== w.base && !(kept && git(['merge-base', tip, kept], { cwd, allowFail: true }).trim() === tip)) {
    const own = kept ? `${ref}-branch` : ref
    git(['update-ref', own, tip], { cwd })
    kept ??= own
  }
  // Also right for a folder that was deleted by hand: only this entry goes, not those of other missing checkouts.
  git(['worktree', 'remove', '--force', w.folder], { cwd, allowFail: true, timeout: 300_000 })
  git(['branch', '-D', w.branch], { cwd, allowFail: true })
  sweep(w, cwd)
  return kept
}
const record = (p, s, result, more, cwd) => log('pieces', { plan: p.goal, task: load('autopilot', null, cwd)?.open ?? null, step: s.id, role: s.work.role, reads: !!s.work.reads, ...(startOf(s.work.token, cwd) ? { model: startOf(s.work.token, cwd).model ?? 'session' } : { model: s.work.model ?? 'session', unseen: true }), effort: s.effort ?? 2, risk: s.work.risk ?? 'low', tries: (s.tries ?? []).length, types: (s.tries ?? []).map((t) => t.type), minutes: minutesOut(s), ...(s.work.tokens ? { tokens: s.work.tokens } : {}), result, ...more }, cwd)

export const added = (list) => list.reduce((n, x) => ({ minutes: n.minutes + (x?.minutes ?? 0), joining: n.joining + (x?.joining ?? 0), tokens: n.tokens + (x?.tokens ?? 0) }), { minutes: 0, joining: 0, tokens: 0 })
/** Adds up what a step has cost so far, attempts that failed included. */
function spend(s, joining = 0) {
  s.spent = added([s.spent, { minutes: minutesOut(s), joining, tokens: s.work.tokens }])
  return joining
}
/** Why nobody gets work now, or null. */
export function closed(p, f, cwd) {
  const { c, run } = f
  const used = agentsUsed(cwd)
  const spent = f.pieces.filter((x) => x.at >= p.started).reduce((n, x) => n + (x.tokens ?? 0), 0)
  if (run?.halted) return 'the owner halted the run'
  if (run && overdue(run)) return overdue(run)
  if (used >= c.team.maxCalls) return `${used} agents were started, team.maxCalls is ${c.team.maxCalls}`
  if (c.team.maxTokens && spent >= c.team.maxTokens) return `${spent} tokens were reported, team.maxTokens is ${c.team.maxTokens}`
  return null
}
function hand(name, id, o, f, cwd) {
  const { c } = f
  /** Everything that speaks against it, for the plan as it is now. */
  const allowed = (p) => {
    const s = stepOf(p, id)
    if (!s || s.finished) throw new Error(`step ${id} is done or gone`)
    const stop = closed(p, f, cwd)
    if (stop) throw new Error(`nothing is handed out: ${stop}`)
    if (isOut(s)) throw new Error(`step ${s.id} is out already, in ${s.work.folder ?? 'an agent that only reads'}`)
    const why = stays(s, f)
    if (why) throw new Error(`step ${s.id} is yours: ${why}`)
    const agents = p.team?.agents || (s.tries?.length ? 1 : 0)
    const reads = readsOnly(s, c)
    // Somebody else's look at a question is worth something also when nothing gets faster.
    if (!agents && !reads) throw new Error(`this plan is done alone: ${p.team?.why ?? 'team.mjs size'}`)
    const waits = schedule(p, f, Math.max(agents, reads ? 1 : 0)).wait.find((w) => w.id === s.id)
    if (waits) throw new Error(`step ${s.id} waits: ${waits.why}`)
    const last = s.tries?.at(-1)
    if (last && !o.different) throw new Error(`it failed before (${last.failed}). --different: what is different this time`)
    const same = o.different && (s.tries ?? []).find((t) => alike(t.did, o.different, 0.8) || alike(t.different ?? '', o.different, 0.8))
    if (same) throw new Error(`that was tried: ${same.did} -> ${same.failed}`)
    return { s, reads }
  }
  const first = allowed(load(name, null, cwd))
  if (!first.reads) {
    if (!clean(cwd)) throw new Error('commit first: an agent starts from the last commit and would not see the rest')
    if (runCheck(first.s.check, { cwd }).ok) throw new Error(`"${first.s.check}" passes before the work, so it cannot tell whether it was done. Give the step a check that fails now (plan.mjs revise)`)
  }
  const { work, words } = change(name, cwd, (p) => {
    const { s, reads } = allowed(p)
    const token = shortId(`${p.started}${s.id}${Date.now()}${process.pid}`)
    const { model, why: because } = modelFor(s, { risk: riskOf(s, f), tries: s.tries?.length ?? 0, history: f.pieces, c })
    const taken = p.steps.filter(isOut).map((x) => x.work.port)
    const port = reads ? null : Array.from({ length: 20 }, (_, i) => 4310 + i).find((n) => !taken.includes(n))
    s.work = { state: 'out', token, ...(reads ? { folder: null } : place(s, token, cwd)), base: git(['rev-parse', 'HEAD'], { cwd }).trim(), at: new Date().toISOString(), role: roleOf(s, c), risk: riskOf(s, f), model, because, agent: agentFor(s, cwd, c), reads, port, ...(o.different ? { different: o.different } : {}) }
    const others = p.steps.filter((x) => isOut(x) && x !== s).flatMap(paths)
    return { work: s.work, words: brief(p, s, { root: cwd, repo: f.repo, folder: s.work.folder, token, port, tries: s.tries ?? [], different: o.different, others, c }) }
  })
  if (work.folder) try { checkout(work, cwd, c) } catch (error) {
    change(name, cwd, (p) => { const s = stepOf(p, id); if (s?.work?.token === work.token) { tidy(s, cwd); s.work = null } })
    throw error
  }
  return [
    `Start one agent now, in the background: subagent_type "${work.agent}"${work.model ? `, model "${work.model}"` : ', no model'} (${work.because}). No isolation: its checkout is there. Its prompt is everything below the line, unchanged.`,
    `When it is done: node .ai-kit/team.mjs collect ${id} - with its last message. Meanwhile go on with your own step; do not look into its work.`,
    '---', words,
  ].join('\n')
}

const COMMIT = 15 * 60_000
const isAlive = (pid) => { try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' } }
/** Removes the places where this step was joined: of this process, and of those that were stopped. Known by their branch, which only this script makes. */
function sweep(w, cwd) {
  const mine = (branch) => { const [, token, pid] = /^(?:refs\/heads\/)?ai-kit-join\/(\w{8})-(\d+)\//.exec(branch ?? '') ?? []; return token === w.token && (Number(pid) === process.pid || !isAlive(Number(pid))) }
  // Twice --force: one that was stopped while git was writing it is locked.
  for (const x of git(['worktree', 'list', '--porcelain'], { cwd }).split('\n\n')) if (mine(/^branch (.+)$/m.exec(x)?.[1])) git(['worktree', 'remove', '--force', '--force', /^worktree (.+)$/m.exec(x)[1]], { cwd, allowFail: true, timeout: 300_000 })
  for (const branch of git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/ai-kit-join/'], { cwd }).split('\n')) if (mine(branch)) git(['branch', '-D', branch], { cwd, allowFail: true })
}
/**
 * Puts exactly what the agent changed on top of `head`, staged in a checkout made for this and removed afterwards. Not
 * a merge of its branch: that would bring back commits which the coordinator has undone since. Neither the folder of
 * the coordinator nor the one of the agent is touched. Its branch name holds the coordinator's, for hooks that read it.
 * @returns {{folder, both}} both: the files that do not fit together.
 */
function putOnTop(w, tip, base, head, cwd, c) {
  sweep(w, cwd)
  const folder = `${w.folder}-join-${process.pid}`
  checkout({ branch: `ai-kit-join/${w.token}-${process.pid}/${currentBranch(cwd)}`, folder, base: head }, cwd, c)
  const at = { cwd: folder, timeout: 300_000 }
  const work = git(['commit-tree', `${tip}^{tree}`, '-p', base, '-m', 'work of one step'], at).trim()
  try { git(['cherry-pick', '--no-commit', '--allow-empty', work], at) } catch (error) {
    const both = [...new Set(git(['diff', '--name-only', '--diff-filter=U'], at).split('\n').filter(Boolean))]
    if (!both.length) throw error
    return { folder, both }
  }
  return { folder, both: [] }
}
/** What is wrong with a result, the first that was found: {type, text}. If nothing is: {folder}, where it lies joined with `head` and staged. */
function judge(p, s, r, f, cwd, head) {
  const { c, run } = f
  const w = s.work
  if (r.blocked) return { type: 'blocked', text: r.blocked }
  if (w.reads) {
    const bad = r.evidence.map((e) => badSource(e.source, cwd)).filter(Boolean)
    return !r.did || !r.evidence.length ? { type: 'answer', text: 'no answer with evidence' } : bad.length ? { type: 'answer', text: bad.join('; ') } : null
  }
  if (!there(w)) return { type: 'nothing', text: 'its checkout is gone' }
  const at = { cwd: w.folder }
  if (git(['branch', '--show-current'], at).trim() !== w.branch) return { type: 'scope', text: 'it left its branch' }
  // Not w.base: after an interrupted collect the work of others is in here already, and it is not this agent's.
  // And not the common commit when the coordinator rewrote history: that one lies before the agent began.
  const tip = git(['rev-parse', 'HEAD'], at).trim()
  const common = git(['merge-base', head, tip], { ...at, allowFail: true }).trim()
  const base = !common || git(['merge-base', common, w.base], at).trim() === common ? w.base : common
  const files = git(['diff', '--name-only', '--no-renames', '-z', base, tip], at).split('\0').filter(Boolean)
  if (!files.length) return { type: 'nothing', text: 'no change was committed' }
  const others = p.steps.filter((x) => x !== s)
  const foreign = files.filter((x) => !covers(s, x) && !(isTest(x, c) && !others.some((y) => covers(y, x))))
  if (foreign.length) return { type: 'scope', text: `changed ${foreign.slice(0, 6).join(', ')}` }
  // Lines taken out of a test that was there can turn a wrong result into a right one.
  const old = new Set(git(['ls-tree', '-r', '--name-only', '-z', base], at).split('\0'))
  const tests = git(['diff', '--numstat', '--no-renames', '-z', base, tip], at).split('\0').filter(Boolean).map((l) => l.split('\t')).filter(([, , x]) => isTest(x, c) && old.has(x))
  const touched = tests.find(([, gone, x]) => gone !== '0' && !covers(s, x))?.[2]
  if (touched) return { type: 'scope', text: `changed or removed lines of an existing test, ${touched}. New tests are fine; an old one has to be in the files of the step` }
  r.look = tests.map(([added, gone, x]) => `the existing test ${x} was changed, +${added} -${gone}`)
  const hidden = files.find((x) => existsSync(join(cwd, x)) && !git(['ls-files', '--', x], { cwd }).trim())
  if (hidden) return { type: 'conflict', text: `${hidden} exists in your checkout, not under version control, and would be overwritten` }
  const shut = files.map((x) => [x, central(x, c) ? 'has one writer, the coordinator' : levelOf([x], c).level === 'high' ? 'high risk' : run ? barred(x, run.limits, c) : isGate(x, c) || isPrivate(x, c) ? 'closed to agents' : null]).find(([, why]) => why)
  if (shut) return { type: 'limit', text: `${shut[0]}: ${shut[1]}` }
  const gate = integrity({ base, cwd: w.folder })
  if (gate.blockers.length || gate.weakened.length) return { type: 'gate', text: [...gate.blockers, ...gate.weakened].join('; ') }
  const check = (command, type, where = w.folder) => {
    const x = runCheck(command, { cwd: where })
    return x.ok ? null : { type: /command not found|Cannot find (module|package)|No module named|ENOENT.*(node_modules|spawn)/.test(x.output) && type === 'check' ? 'environment' : type, text: `${command} fails\n${condense(x.output, false).text}` }
  }
  const alone = check(s.check, 'check')
  if (alone) return alone
  const { folder, both } = putOnTop(w, tip, base, head, cwd, c)
  if (both.length) return { type: 'conflict', text: `does not fit to what came in meanwhile: ${both.join(', ')}` }
  if (base !== head) for (const x of [s, ...others.filter((y) => y.finished && y.finished > w.at && y.check)]) { const bad = check(x.check, 'combination', folder); if (bad) return { ...bad, text: `with the other steps, the check of step ${x.id}, on what is committed (a check that needs generated files has to make them): ${bad.text}` } }
  return { folder, tip }
}
/** Two decisions that say the opposite. Compares words, so it finds the plain cases only. */
export const contradictions = (p, s, r) => p.steps.filter((x) => x !== s && x.result).flatMap((x) => x.result.decisions.flatMap((d) => r.decisions.filter((e) => relation({ lesson: d, when: ['*'] }, { lesson: e, when: ['*'] }) === 'opposite').map((e) => `step ${x.id} decided "${d}", step ${s.id} "${e}"`)))
/** An attempt that did not work: what it was, whether anybody should try again, and who. */
export function fail(p, s, r, bad, c) {
  s.tries = [...(s.tries ?? []), { did: r.did || '(said nothing)', failed: bad.text.split('\n')[0].slice(0, 200), type: bad.type, ...(s.work.different ? { different: s.work.different } : {}) }]
  const kind = FAILS[bad.type]
  // Twice the same kind of failure is no accident of one agent.
  const twice = s.tries.filter((t) => t.type === bad.type).length > 1
  const again = kind.again && !twice && s.tries.length <= c.team.maxRetries
  if (!again) s.here = `${s.tries.length} attempt(s) by an agent failed (${bad.type})`
  return { again, what: kind.what }
}
/** The commit of this step, when an earlier collect was interrupted after it was made. */
const joined = (s, cwd) => git(['log', '--format=%h%x00%b%x01', `${s.work.base}..HEAD`], { cwd, allowFail: true }).split('\x01').map((x) => x.trim().split('\0')).find(([, body]) => body?.split('\n').includes(`Step: ${s.id} (${s.work.token})`))?.[0] ?? null
function collect(name, id, o, f, cwd) {
  let p = load(name, null, cwd)
  let s = stepOf(p, id)
  if (!isOut(s)) throw new Error(`step ${id} is not out`)
  const { token, reads, folder } = s.work
  const began = Date.now()
  /** Judging, testing together and joining: what a comparison with working alone must not forget. */
  const joining = () => Math.max(0.01, Math.round((Date.now() - began) / 600) / 100)
  const r = resultOf(read(o._[1] ?? '-'))
  const { c } = f
  if (o.tokens !== undefined && !/^\d+$/.test(o.tokens)) throw new Error('--tokens is a number, as the runtime reported it')
  /** This step in the plan as it is now, or an end: somebody cancelled it while it was judged. */
  const mine = (q) => { const t = stepOf(q, id); if (t?.work?.token !== token) throw new Error(`step ${id} was cancelled or collected meanwhile`); if (o.tokens !== undefined) t.work.tokens = Number(o.tokens); return t }
  let commit = reads ? null : joined(s, cwd)
  if (!reads && !commit) {
    if (!r.blocked && there(s.work) && !clean(folder)) throw new Error(`not everything in ${folder} is committed. Ask its agent to commit or remove the rest`)
  }
  try { for (let round = 1; ; round++) {
    const head = git(['rev-parse', 'HEAD'], { cwd }).trim()
    const said = commit ? null : judge(p, s, r, f, cwd, head)
    const bad = said?.type ? said : null
    if (bad) {
      const [{ again, what }, kept] = change(name, cwd, (q) => { const t = mine(q); const said = fail(q, t, r, bad, c); record(q, t, 'failed', { type: bad.type, joining: spend(t, joining()) }, cwd); const ref = tidy(t, cwd); t.work = null; return [said, ref] })
      return { text: `NOT ACCEPTED (${bad.type}): ${bad.text}\n${what}${kept ? `\nIts work is kept: git diff ${s.work.base.slice(0, 12)} ${kept}` : ''}\n${again ? `One more agent may try: node .ai-kit/team.mjs hand ${id} --different "<what is different, with the cause>". Or do it yourself.` : `Step ${id} is yours now, also in other words; only a step with a new id is a new one. The other steps go on.`}`, code: 1 }
    }
    let ready = null
    if (!reads && !commit) {
      const at = { cwd: said.folder, timeout: COMMIT }
      const task = load('autopilot', null, cwd)?.open
      // The hooks of the project as the coordinator has them: some are made at installation and are in no other checkout.
      const hooks = resolve(cwd, git(['rev-parse', '--git-path', 'hooks'], { cwd }).trim())
      // Nothing staged: the same content was committed by hand already.
      if (git(['diff', '--cached', '--name-only'], at).trim()) git(['-c', `core.hooksPath=${hooks}`, 'commit', '--quiet', '-F', '-'], { ...at, input: `${s.do.split('\n')[0].slice(0, 72)}\n\n${r.did}\n\nStep: ${s.id} (${token})${task ? `\nTask: ${task}` : ''}\n` })
      ready = git(['rev-parse', 'HEAD'], at).trim()
    }
    const done = change(name, cwd, (q) => {
      const t = mine(q)
      if (ready) {
        // What was tested together is not what is here any more: judged again with the rest.
        if (git(['rev-parse', 'HEAD'], { cwd }).trim() !== head) return null
        // Only forward, and git refuses when it would touch something that is not committed. So nothing is ever undone here.
        try { git(['-c', 'merge.autostash=false', 'merge', '--ff-only', '--quiet', ready], { cwd, timeout: 300_000 }) } catch (error) { throw new Error(`the result is fine and stays where it is, but your folder has changes in the same files. Commit them, then collect again.\n${error.message.split('\n').slice(0, 4).join('\n')}`) }
        commit = git(['rev-parse', '--short', 'HEAD'], { cwd }).trim()
      }
      t.result = r
      record(q, t, 'accepted', { commit, joining: spend(t, joining()) }, cwd)
      // What was committed after the judgement is not in the result, and not lost.
      const later = said?.tip && git(['rev-parse', '--verify', '--quiet', `refs/heads/${t.work.branch}`], { cwd, allowFail: true }).trim() !== said.tip
      // Joined before an interruption: nobody can say any more whether something came later, so all of it is kept.
      const resumed = !reads && !said
      const ref = reads ? null : tidy(t, cwd, !!later || resumed)
      if (ref) r.uncertain.push(resumed ? `the joining was interrupted; what the agent had made is also kept as ${ref}, should something be missing` : `the agent committed more after its result; that is not joined and kept as ${ref}`)
      Object.assign(t, { work: null, handed: true, finished: new Date().toISOString() })
      return { q, t }
    })
    if (done) return [`ACCEPTED: step ${id}${commit ? `, joined as ${commit}: its check passes together with the rest` : ''}. ${r.did}`,
      ...(r.look ?? []).map((x) => `LOOK: ${x}. Does it still check the same?`), ...r.found.map((x) => `found: ${x}`), ...r.uncertain.map((x) => `NOT CHECKED: ${x}`),
      ...contradictions(done.q, done.t, r).map((x) => `CONTRADICTION: ${x}. Settle it with something that can be seen before anything builds on it: a test, a place in the code, the criteria. Not by asking who is more sure.`),
      '', next(done.q, f, cwd)].join('\n')
    if (round === 3) throw new Error('your branch changes while the result is judged. Collect again when it is quiet')
    p = load(name, null, cwd)
    s = mine(p)
  } } finally { if (!reads) sweep({ folder, token }, cwd) }
}
/** Called off: by the coordinator, or because the task of a run was closed. */
export function cancel(p, s, why, cwd) {
  spend(s)
  record(p, s, 'cancelled', { why }, cwd)
  const kept = tidy(s, cwd)
  s.work = null
  return kept
}
export function cancelAll(name, why, cwd = ROOT) {
  if (!load(name, null, cwd)) return []
  return change(name, cwd, (p) => p.steps.filter(isOut).map((s) => cancel(p, s, why, cwd)).filter(Boolean))
}
/** Steps an agent works on now, for whoever must not go on without them. */
export const outOf = (p) => p?.steps.filter(isOut).map((s) => s.id) ?? []

export function next(p, f, cwd) {
  const n = schedule(p, f, p.team?.agents ?? 0)
  const stop = n.hand.length ? closed(p, f, cwd) : null
  const late = n.out.filter((s) => minutesOut(s) >= f.c.team.maxMinutes)
  const gone = n.out.filter((s) => s.work.folder && !there(s.work))
  if (!n.here && !n.hand.length && !n.out.length) return p.steps.every((s) => s.finished) ? 'every step is done: node .ai-kit/plan.mjs finish' : `nothing can start: ${n.wait.map((w) => `${w.id} ${w.why}`).join('; ')}`
  return [
    ...(stop ? [`no more agents: ${stop}`] : n.hand.map((s) => `HAND OUT ${s.id} (${roleOf(s, f.c)}): node .ai-kit/team.mjs hand ${s.id}`)),
    n.here ? `YOURS ${n.here.id}: ${n.here.do}${stays(n.here, f) ? ` (${stays(n.here, f)})` : ''}. Details: node .ai-kit/plan.mjs next` : n.out.length ? 'Nothing for you until a result is in. Wait for it; do not look at the work of the agents.' : '',
    ...n.out.map((s) => `OUT ${s.id}: ${s.work.role}, ${minutesOut(s)} min${gone.includes(s) ? ', ITS CHECKOUT IS GONE: cancel it' : late.includes(s) ? `, LONGER THAN ${f.c.team.maxMinutes}: ask for what is there, or cancel it` : ''}`),
    ...n.wait.map((w) => `WAITS ${w.id}: ${w.why}`),
  ].filter(Boolean).join('\n')
}
/** For the plan, when it is set or revised: the decision is made there and kept with it. */
export function organise(p, cwd = ROOT, c = config()) {
  const f = facts(cwd, c)
  p.team = size(p, f)
  const think = opinions(p, f)
  p.team.opinions = think.filter((x) => x.ask).map((x) => x.s.id)
  return [
    p.team.agents ? `TOGETHER, with ${p.team.agents} agent(s) at a time: ${p.team.why}. Longest way: ${p.team.path.join(' > ')}. Go on with: node .ai-kit/team.mjs next` : `ALONE: ${p.team.why}.`,
    ...(p.team.agents ? sharing(f.pieces).map((x) => `Seen here before: ${x}`) : []),
    ...think.map(({ s, why, ask }) => `Decide step ${s.id} before it begins (${why[0]}): node .ai-kit/reason.mjs open "${s.do.replace(/["`$\\]/g, '').slice(0, 80)}" --files ${paths(s).join(',')} --effort ${s.effort ?? 2} --risk ${riskOf(s, f)}${ask ? `, then "reason.mjs ask": up to ${c.reasoning.maxAdvisers} independent proposal(s), for quality and not for speed, about ${Math.round(tokensPerAgent(f.pieces) / 1000)},000 tokens each` : '. One mind is enough for it'}`),
  ].join('\n')
}
/** How the plan was worked on, for the records of the task and for the comparisons of experiment.mjs. byHand: steps an agent failed at and the coordinator did. */
export const summary = (p) => {
  const spent = added([p.spent, ...p.steps.map((s) => s.spent)])
  return { agents: p.team?.agents ?? 0, urgency: p.urgency ?? 'normal', handed: p.steps.filter((s) => s.handed).length, failed: p.steps.reduce((n, s) => n + (s.tries?.length ?? 0), 0), conflicts: p.steps.reduce((n, s) => n + (s.tries ?? []).filter((t) => ['conflict', 'combination'].includes(t.type)).length, 0), byHand: p.steps.filter((s) => s.finished && !s.handed && s.tries?.length).length, agentMinutes: spent.minutes, joining: Math.round(spent.joining * 100) / 100, tokens: spent.tokens || null, ...(p.team?.tokens ? { expected: { time: p.team.together / Math.max(1, p.team.alone), tokens: p.team.tokens.together } } : {}) }
}

/** What the records say, by role and model. They were not chosen for a comparison, so they rank nothing. */
export function performance(pieces) {
  const groups = new Map()
  for (const x of pieces) { const k = `${x.role}, ${x.model}`; groups.set(k, [...(groups.get(k) ?? []), x]) }
  return [...groups].map(([who, all]) => {
    const types = all.filter((x) => x.type).map((x) => x.type)
    const tokens = all.filter((x) => x.tokens)
    return { who, attempts: all.length, accepted: all.filter((x) => x.result === 'accepted').length, first: all.filter((x) => x.result === 'accepted' && !x.tries).length, cancelled: all.filter((x) => x.result === 'cancelled').length, minutes: Math.round(all.reduce((n, x) => n + x.minutes, 0) / all.length), tokens: tokens.length ? Math.round(tokens.reduce((n, x) => n + x.tokens, 0) / tokens.length) : null, failures: [...new Set(types)].map((t) => `${t} ${types.filter((x) => x === t).length}`) }
  })
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest, { flags: ['json'] })
  if (command === 'record') {
    const all = performance(readLog('pieces', cwd))
    return o.json ? JSON.stringify({ version: 1, pieces: all }, null, 1) : all.map((x) => `${x.who}: ${x.accepted} of ${x.attempts} accepted, ${x.first} at the first try, ${x.minutes} min${x.tokens ? `, ${x.tokens} tokens where reported` : ', tokens not reported'}${x.failures.length ? `; failed: ${x.failures.join(', ')}` : ''}`).join('\n') + (all.length ? '\nDifferent steps, so this compares nothing. Alone against together: an experiment of the kind "workflow" (experiment.mjs form).' : 'nothing was handed out yet')
  }
  const { name, p } = planOf(cwd)
  if (!p) throw new Error('this branch has no plan. One step needs none, and no team either; more: node .ai-kit/plan.mjs set')
  const f = facts(cwd, c)
  if (command === 'status') {
    const s = { version: 1, goal: p.goal, team: p.team ?? null, agentsStarted: agentsUsed(cwd), limits: c.team, steps: p.steps.map((x) => ({ id: x.id, do: x.do, state: x.finished ? 'done' : isOut(x) ? 'out' : 'open', files: x.files ?? [], after: x.after ?? [], risk: riskOf(x, f), role: roleOf(x, c), ...(isOut(x) ? { folder: x.work.folder, minutes: minutesOut(x) } : {}), tries: x.tries ?? [], result: x.result ?? null })) }
    return o.json ? JSON.stringify(s, null, 1) : [`${p.goal}: ${p.team?.agents ? `together, ${p.team.agents} at a time` : `alone, ${p.team?.why ?? 'not decided'}`}; ${s.agentsStarted} of ${c.team.maxCalls} agents started`, ...s.steps.map((x) => `${x.state.padEnd(4)} ${x.id} ${x.do}${x.folder ? `  ${x.folder}` : ''}${x.tries.length ? `  failed: ${x.tries.map((t) => t.type).join(', ')}` : ''}`)].join('\n')
  }
  if (command === 'size') { const said = change(name, cwd, (q) => { const out = organise(q, cwd, c); p.team = q.team; return out }); return `${said}\nalone ${p.team.alone} units and about ${p.team.tokens.alone} tokens, together ${p.team.together} and ${p.team.tokens.together}: estimates from the efforts in the plan and earlier steps, not a measurement` }
  if (command === 'next') return next(p, f, cwd)
  const s = p.steps.find((x) => String(x.id) === o._[0])
  if (!['hand', 'collect', 'cancel'].includes(command)) throw new Error('commands: size, next, hand, collect, cancel, status, record')
  if (!s) throw new Error(`no step ${o._[0] ?? ''}`)
  if (command === 'hand') { if (s.finished) throw new Error('already done'); return hand(name, s.id, o, f, cwd) }
  if (command === 'collect') return collect(name, s.id, o, f, cwd)
  if (!isOut(s)) throw new Error(`step ${s.id} is not out`)
  if (!o.why) throw new Error('--why: it is kept with the records')
  const [kept, now] = change(name, cwd, (q) => { const t = stepOf(q, s.id); if (!isOut(t)) throw new Error(`step ${s.id} is not out any more`); return [cancel(q, t, o.why, cwd), q] })
  return `cancelled ${s.id}${kept ? `, its work is kept as ${kept}` : ''}. Stop its agent too, if it still runs.\n${next(now, f, cwd)}`
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
