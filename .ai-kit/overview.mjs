// Everything the kit knows about this project, as data for the page of dashboard.mjs. It reads the records and
// functions that are there anyway, writes nothing, and keeps no copy. What nobody measured is said to be unknown:
// null stays null, and no number is made up. Texts are cleaned of secrets once more before they leave.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { capabilities } from './abilities.mjs'
import { backlog, gradeOf, stateOf } from './backlog.mjs'
import { answers } from './context.mjs'
import { open, scan } from './debt.mjs'
import { brief, effortOf, fromIdeas, sideOf, specification, survey } from './discover.mjs'
import { checkCost, sessions, sessionsDir } from './efficiency.mjs'
import { main as evaluate } from './evaluate.mjs'
import { behaviour, engine, look, told } from './evolve.mjs'
import { standing } from './flow.mjs'
import { main as experiment } from './experiment.mjs'
import { settingOf } from './improve.mjs'
import { redact } from './integrity.mjs'
import { QUESTIONS, judged, understanding } from './judgement.mjs'
import { advise, badSettings, diagnose } from './kit.mjs'
import { CONFIG_PATH, DEFAULTS, ROOT, config, git, merge, needsAudit, readState, snapshot } from './lib.mjs'
import { clock, describe, lapsed, limitsOf, paused, stepsOf } from './limits.mjs'
import { confidence, lessons } from './memory.mjs'
import { worktrees } from './parallel.mjs'
import { current, roadmap, states } from './roadmap.mjs'
import { KIT_SKILLS, installed } from './skills.mjs'
import { currentBranch, load, readLog, slug, views } from './state.mjs'
import { evolutionOf } from './research.mjs'
import { performance } from './team.mjs'
import { expected, reserve } from './time.mjs'

const LONG = 600
const parse = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
/** No secrets, no home folder, no endless texts. Applied to everything, also to names. */
export function clean(v, long = LONG) {
  if (typeof v === 'string') { const t = redact(v).replaceAll(homedir(), '~'); return t.length > long ? `${t.slice(0, long - 3)}...` : t }
  if (Array.isArray(v)) return v.map((x) => clean(x, long))
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, long)])) : v
}
const lastOf = (attempts) => [...new Map(attempts.map((a) => [a.id, a])).values()]
const tried = (a) => ({ failed: (a.tries ?? []).filter((t) => t.failed).length, first: a.state === 'done' && a.tries?.length === 1 })

/* ---------- Now ---------- */

/** One task of a run or of everyday work, as the page shows it. */
const taskOf = (a) => ({
  id: a.id, title: a.title, kind: a.kind, state: a.state, by: a.by === 'session' ? 'session' : 'run', at: a.at ?? a.ended ?? a.started, minutes: a.minutes ?? null, expected: a.expected ?? null, effort: a.effort ?? null,
  lines: a.lines ?? null, files: (a.files ?? []).slice(0, 8), why: a.why ?? null, needs: a.needs ?? null, tries: (a.tries ?? a.attempts ?? []).map((t) => ({ did: t.did, failed: t.failed ?? null, type: t.type ?? null })), ...tried({ ...a, tries: a.tries ?? a.attempts }),
  level: a.level ?? null, skills: a.skills ?? [], checked: a.checked ?? null, measured: a.measured ?? null, commits: (a.commits ?? []).map((c) => String(c).slice(0, 8)), useful: a.useful ?? null, missing: a.missing ?? null,
})
function runNow(cwd) {
  const run = load('autopilot', null, cwd)
  if (!run) return null
  const t = clock(run, { cwd })
  const l = run.limits
  const tasks = run.tasks.map((x) => ({
    ...taskOf({ ...x, minutes: Math.max(0, clock({ started: x.started, pauses: [...(run.pauses ?? []), ...(x.ended ? [{ from: x.ended }] : [])] }, { cwd }).active) }), started: x.started, ended: x.ended ?? null,
    criteria: (x.criteria ?? []).map((k) => ({ text: k.text, result: k.result ?? null, check: k.check ?? null })), measured: x.measured ?? null,
  }))
  const lines = run.tasks.filter((x) => x.state === 'done').reduce((n, x) => n + (x.lines ?? 0), 0)
  return {
    goal: run.goal, branch: run.branch, mode: l.mode, focus: l.focus ?? null, started: run.started, open: run.open, allowed: describe(l), accepted: run.accepted.length,
    state: run.halted ? 'stopped' : paused(run) ? 'paused' : lapsed(run) ? 'too old' : t.last !== null && t.last > 15 ? 'silent' : 'working',
    time: { ...t, max: l.maxMinutes, reserve: reserve(l.maxMinutes), left: Math.max(0, l.maxMinutes - t.active) },
    budget: { tasks: [tasks.filter((x) => x.state === 'done').length, l.maxTasks], lines: [lines, l.maxLines], steps: [stepsOf(cwd), l.maxSteps] }, pauses: run.pauses ?? [], tasks,
  }
}
function checks(cwd, c) {
  const now = snapshot({ cwd })
  const receipt = now.id ? readState(`verify-${now.id}`, cwd) : null
  return { risk: now.risk.level, reasons: now.risk.reasons ?? [], result: !now.id ? 'nothing to check' : receipt?.result ?? null, audit: needsAudit(now.risk, c) ? (readState(`audit-${now.id}`, cwd)?.verdict ?? 'needed') : 'not needed', configured: c.checks.map((x) => ({ name: x.name, run: x.run })) }
}
export function now(cwd = ROOT, c = config()) {
  const manifest = parse(join(cwd, '.ai-kit/manifest.json'))
  const last = load('autopilot-last', null, cwd)
  const attempts = lastOf(readLog('attempts', cwd))
  const changed = git(['status', '--porcelain'], { cwd }).split('\n').filter(Boolean).length
  return {
    project: { name: basename(cwd), path: cwd, branch: currentBranch(cwd), base: c.base, ahead: Number(git(['rev-list', '--count', `${c.base}..HEAD`], { cwd, allowFail: true }).trim() || 0), changed, commit: git(['log', '-1', '--format=%h %s'], { cwd, allowFail: true }).trim(), version: manifest?.version ?? null, components: manifest?.components ?? [] },
    health: diagnose(cwd), checks: checks(cwd, c), standing: standing(cwd), run: runNow(cwd),
    last: last && { goal: last.goal, stop: last.stop, started: last.started, ended: last.ended, mode: last.limits?.mode, minutes: last.minutes ?? Math.max(0, Math.round(clock(last, { cwd, now: Date.parse(last.ended) }).active)), tasks: last.tasks.map(taskOf), report: last.report?.split('\n') ?? [] },
    // What a start asks for is decided there and by the owner; the page only writes the sentence.
    start: { mode: c.autonomy.mode, minutes: c.autonomy.maxMinutes, longest: c.autonomy.maxSessionMinutes, kinds: c.autonomy.kinds, scope: c.autonomy.scope, protect: c.autonomy.protect, risk: c.autonomy.maxRisk, web: !!c.discovery.web, self: Object.keys(c.evolution.allow).length > 0, words: (() => { try { return describe(limitsOf(c.autonomy, {})) } catch (error) { return error.message } })() },
    counts: { done: attempts.filter((a) => a.state === 'done').length, tasks: attempts.length, lessons: lessons(cwd, c).length, waiting: attempts.filter((a) => a.state === 'blocked' && a.needs).length },
    recent: attempts.slice(-6).reverse().map(taskOf),
  }
}

/* ---------- Direction ---------- */

/** Ten headings for a reader. The kinds behind them are those of the backlog. */
export const AREAS = { 'Product opportunities': ['new feature'], Innovation: ['innovation'], 'Interface and experience': ['user experience', 'accessibility'], 'Functional gaps': ['missing functionality', 'incomplete workflow'], Architecture: ['architecture', 'maintainability'], Performance: ['performance'], Reliability: ['reliability', 'bug'], Simplification: ['simplification'], Automation: ['automation'] }
const SIDE = { product: 'Functional gaps', innovation: 'Innovation', experience: 'Interface and experience', architecture: 'Architecture', performance: 'Performance', reliability: 'Reliability', simplification: 'Simplification' }
const OWN = 'Self-improvement'
export const areaOf = (kind) => Object.keys(AREAS).find((a) => AREAS[a].includes(kind)) ?? SIDE[sideOf(kind)] ?? 'Reliability'
/** What was seen in use of something finished, weeks later. Who built it is not asked: useful of a task is their word. */
const cameOf = (x) => (x ? { is: x.is ?? null, saw: x.saw ?? null, misjudged: x.misjudged ?? null, at: x.at ?? null, again: x.again ?? null } : null)
const month = (at) => String(at).slice(0, 7)
/**
 * Everything that was found, open or answered, from the backlog and the records of the work. about: the product or the
 * kit itself. What nobody rated or measured stays null.
 */
/**
 * All that a yes would be enough for, best first, and how long a run needs for it: the time of the tasks with the share
 * of the closing, and enough of it that the number of tasks grows with it (time.mjs scaled). Whole hours, at most what
 * the owner allows; "fits" says whether that is enough. It only prepares the words: the yes is given in Claude Code.
 */
export function together(list, attempts = [], a = config().autonomy) {
  const all = list.filter((x) => x.about === 'product' && x.spec && ['open', 'accepted'].includes(x.state))
  const work = all.reduce((n, x) => n + expected(x.ratings?.effort, attempts).minutes, 0)
  const need = Math.max(work / 0.85, (all.length * a.maxMinutes) / Math.max(1, a.maxTasks))
  const hours = Math.max(1, Math.ceil(need / 60))
  const most = Math.max(1, Math.floor(a.maxSessionMinutes / 60))
  return { ids: all.map((x) => x.id), hours: Math.min(hours, most), fits: hours <= most, risky: all.filter((x) => x.risk === 'high').length, looksOnly: a.mode === 'discovery' }
}
export function discoveries(cwd = ROOT, c = config()) {
  const s = survey({ c })
  const attempts = readLog('attempts', cwd)
  const seen = views(cwd)
  const thought = load('reasoning', { items: {} }, cwd).items ?? {}
  const live = new Map([...s.list, ...s.outdated.map((x) => ({ ...x, gone: x.outdated[0] }))].map((x) => [x.id, x]))
  const ended = fromIdeas(s.ideas).filter((x) => !live.has(x.id))
  // Counted by a script and answered: only the answer is left of it.
  const answered = Object.entries(s.decisions).filter(([id, d]) => !live.has(id) && !s.ideas[id] && d.title).map(([id, d]) => ({ id, kind: d.kind, title: d.title, files: d.files ?? [], items: [], bare: true }))
  const list = [...live.values(), ...ended, ...answered].map((x) => {
    const d = s.decisions[x.id]
    const i = x.idea
    const mine = attempts.filter((a) => a.id === x.id)
    const choice = thought[x.id]?.rounds?.at(-1)?.draft
    const measured = mine.at(-1)?.measured ?? null
    return {
      id: x.id, about: 'product', title: x.title, area: areaOf(x.kind), kind: x.kind, text: i ? i.problem : x.items[0] ?? null, solution: i?.solution ?? null, who: i?.who ?? null,
      grade: x.bare ? null : gradeOf(x), at: i?.at ?? s.first[x.id] ?? null, from: i?.from ?? null, state: x.gone ? 'outdated' : stateOf(d) ?? 'open', gone: x.gone ?? null, why: d?.why ?? null, by: d ? d.by ?? 'owner' : null, decided: d?.at ?? null, until: d?.until ?? null, agreed: !!d?.agreed,
      evidence: i ? i.evidence.map((e) => ({ ref: e.at ?? e.seen ?? e.run ?? `not found in ${e.in ?? 'the code'}`, text: e.has ?? e.absent, says: e.says ?? null })) : x.items.slice(0, 6).map((t) => ({ ref: null, text: t, says: null })), outside: i?.outside ?? [],
      pictures: i ? [...new Set(i.evidence.flatMap((e) => (e.seen && seen[e.seen]?.shot?.path ? [basename(seen[e.seen].shot.path)] : [])))] : [],
      ratings: i ? { value: i.value, impact: i.impact, innovation: i.innovation, technical: i.technical, effort: i.effort } : x.bare ? null : { effort: effortOf(x) }, risk: x.risk ?? i?.risk ?? null, sure: x.sure ?? null, score: x.score ?? null, wanted: x.wanted ?? null, first: x.first ?? null,
      instead: i?.instead ?? null, options: choice?.options?.map((o) => `${o.name}${o.name === choice.choice ? ' (chosen)' : ''}`) ?? [], nothing: i?.nothing ?? null, success: i?.success ?? null, mustNot: i?.mustNot ?? [], unsure: i?.unsure ?? null, assumes: i?.assumes ?? [], test: i?.test ?? null, despite: i?.despite ?? null, came: cameOf(s.came[x.id]),
      files: x.files.slice(0, 8), work: mine.slice(-4).map(taskOf), measured, spec: live.has(x.id) && !x.gone,
    }
  })
  const own = selfFound(cwd, c, attempts)
  const u = understanding(answers(cwd, '', c))
  const all = [...list, ...own]
  const months = {}
  const add = (at, k) => { if (at) (months[month(at)] ??= { found: 0, kept: 0, rejected: 0, givenUp: 0, seen: 0 })[k]++ }
  for (const x of list) { add(x.at ?? x.decided, 'found'); if (x.state === 'done') add(x.decided, 'kept'); if (x.state === 'dismissed') add(x.decided, 'rejected'); if (x.state === 'blocked') add(x.decided, 'givenUp'); if (x.came?.is ? x.came.is !== 'no' : x.work.at(-1)?.useful?.seen) add(x.came?.at ?? x.work.at(-1).at, 'seen') }
  const rank = (x) => (x.score ?? -1) + (['done', 'dismissed'].includes(x.state) ? -1000 : 0) + ({ high: 500, low: -500 }[x.wanted] ?? 0)
  all.sort((a, b) => rank(b) - rank(a) || String(b.decided ?? b.at).localeCompare(String(a.decided ?? a.at)))
  return {
    list: all.slice(0, 300), total: all.length, together: together(all, attempts, c.autonomy), areas: [...Object.keys(AREAS), OWN],
    months: Object.entries(months).sort().slice(-12).map(([from, m]) => ({ from, ...m })), looked: Object.entries(s.looked).map(([side, l]) => ({ side, at: l.at })),
    product: [...u.known.map((x) => ({ question: QUESTIONS[x.key], answer: x.answer })), ...u.open.map((x) => ({ question: QUESTIONS[x.key], answer: null, outdated: x.outdated }))],
  }
}
/** What the kit found about its own way of working, from the store of evolve.mjs. */
function selfFound(cwd, c, attempts) {
  const items = Object.values(load('evolution', {}, cwd).items ?? {})
  const base = { about: 'kit', area: OWN, solution: null, who: null, from: null, gone: null, by: null, until: null, agreed: false, outside: [], pictures: [], ratings: null, risk: null, sure: null, score: null, wanted: null, first: null, instead: null, options: [], nothing: null, success: null, mustNot: [], unsure: null, assumes: [], test: null, despite: null, came: null, files: [], measured: null, spec: false }
  const proof = (list) => (list ?? []).slice(0, 8).map((text) => ({ ref: null, text, says: null }))
  const tried = (x) => { try { return x.trials?.length || x.state === 'active' ? told(behaviour({ trials: [], history: [], versions: [], ...x }, attempts, c)) : null } catch { return null } }
  return [
    ...look(cwd, c).map((o) => ({ ...base, id: o.id, kind: o.kind, title: o.what, text: o.why ?? null, grade: 'observed', at: null, state: 'open', why: null, decided: null, evidence: proof(o.evidence), work: [], command: null })),
    ...items.map((x) => ({ ...base, id: x.id, kind: x.kind, title: x.name ?? x.what, text: x.what, grade: 'observed', at: x.history?.[0]?.at ?? null, state: x.state, why: x.history?.at(-1)?.why ?? null, decided: x.history?.at(-1)?.at ?? null, solution: x.versions?.at(-1)?.why ?? null, evidence: proof(x.evidence), work: [], measured: tried(x), command: x.state === 'active' ? `node .ai-kit/evolve.mjs rollback ${x.id} --why "..."` : ['candidate', 'evaluated'].includes(x.state) ? `node .ai-kit/evolve.mjs show ${x.id}` : null })),
  ].filter((x, i, l) => l.findIndex((y) => y.id === x.id) === i)
}
/** The complete task text of one entry, as an agent gets it. */
export function spec(cwd = ROOT, c = config(), id = '') {
  const s = survey({ c })
  const x = s.list.find((y) => y.id === id)
  if (!x) throw new Error('there is no open entry of this name')
  return { id, text: brief(x, s), thinking: specification(x, s).thinking }
}
export function tasks(cwd = ROOT) {
  const all = lastOf(readLog('attempts', cwd))
  const branch = slug(currentBranch(cwd))
  const plan = load(`plans/${branch}`, null, cwd)
  const work = load(`work/${branch}`, null, cwd)
  const { ideas, came } = backlog(cwd)
  const pairs = Object.values(load('views', {}, cwd).work ?? {}).flatMap((w) => Object.values(w)).filter((v) => v.before?.shot && v.after?.shot)
  // A picture belongs to the task that was in work when it was taken.
  const shots = (a) => pairs.filter((v) => { const end = Date.parse(a.at); const t = Date.parse(v.after.at); return t <= end && t >= end - ((a.minutes ?? 0) + 5) * 60_000 }).slice(0, 2).map((v) => ({ view: v.view, width: v.width, before: basename(v.before.shot.path), after: basename(v.after.shot.path) }))
  return {
    list: all.slice(-150).reverse().map((a) => ({ ...taskOf(a), pictures: shots(a), came: cameOf(came[a.id]), idea: ideas[a.id] ? { problem: ideas[a.id].problem, solution: ideas[a.id].solution, who: ideas[a.id].who } : null })), total: all.length, sessions: readLog('autopilot', cwd).slice(-20).reverse().map((r) => ({ at: r.at, minutes: r.minutes, done: r.done, blocked: r.blocked, mode: r.mode, stop: r.stop })), work: work?.id ? { id: work.id, title: work.title, kind: work.kind, started: work.started } : null,
    pictures: Object.values(Object.assign({}, ...Object.values(load('views', {}, cwd).work ?? {}))).filter((v) => v.before?.shot && v.after?.shot).slice(-12).map((v) => ({ view: v.view, width: v.width, before: basename(v.before.shot.path), after: basename(v.after.shot.path), at: v.after.at })),
    plan: plan ? { goal: plan.goal, steps: plan.steps.map((s) => ({ id: s.id, do: s.do, done: !!s.finished, out: s.work?.state === 'out', after: s.after ?? [], check: s.check ?? s.manual ?? null })) } : null,
  }
}
export function agents(cwd = ROOT, c = config()) {
  const plan = load(`plans/${slug(currentBranch(cwd))}`, null, cwd)
  const pieces = readLog('pieces', cwd)
  return {
    limits: { agents: c.team.maxAgents, calls: c.team.maxCalls, minutes: c.team.maxMinutes }, installed: installed(cwd, 'agents').map((a) => ({ name: a.name, description: a.description })),
    out: (plan?.steps ?? []).filter((s) => s.work?.state === 'out').map((s) => ({ step: s.id, do: s.do, role: s.work.role, model: s.work.model ?? 'as the session', at: s.work.at, files: s.files ?? [] })),
    record: performance(pieces), pieces: pieces.slice(-40).reverse().map((p) => ({ at: p.at, step: p.step, role: p.role, model: p.model ?? null, result: p.result, minutes: p.minutes ?? null, tokens: p.tokens ?? null, plan: p.plan })),
    reviews: readLog('audits', cwd).slice(-20).reverse().map((a) => ({ at: a.at, verdict: a.verdict, findings: a.findings ?? [] })),
  }
}
export function project(cwd = ROOT) {
  const r = roadmap(cwd)
  const attempts = readLog('attempts', cwd)
  const { decisions } = backlog(cwd)
  const st = r ? states(r, { attempts, decisions }) : null
  const open = r ? current(r).map((m) => m.id) : []
  return {
    objective: r && { text: r.objective ?? r.goal ?? r.title, started: r.started, budget: r.budget ?? null, milestones: r.milestones.map((m) => ({ id: m.id, title: m.title ?? m.do ?? m.goal, reached: !!m.reached, current: open.includes(m.id), after: m.after ?? [], tasks: (m.tasks ?? []).map((t) => ({ id: t.id, what: t.do ?? t.what ?? t.entry ?? t.title, state: [...st.values()].find((x) => x.task === t)?.state ?? null })) })) },
    checkouts: worktrees(cwd).map((w) => ({ path: w.path, branch: w.branch ?? null, here: w.path === cwd })),
    commits: git(['log', '-25', '--format=%h%x00%cI%x00%s'], { cwd, allowFail: true }).split('\n').filter(Boolean).map((l) => { const [id, at, subject] = l.split('\0'); return { id, at, subject } }),
    branches: git(['for-each-ref', '--sort=-committerdate', '--count=12', '--format=%(refname:short)%00%(committerdate:iso-strict)%00%(subject)', 'refs/heads'], { cwd, allowFail: true }).split('\n').filter(Boolean).map((l) => { const [name, at, subject] = l.split('\0'); return { name, at, subject } }),
  }
}

/* ---------- Learning ---------- */

export function memory(cwd = ROOT, c = config()) {
  return {
    limit: c.memory.limit, file: c.memory.file,
    list: lessons(cwd, c).map((l) => ({ id: l.id, lesson: l.lesson, kind: l.kind ?? 'project', status: l.status ?? null, when: l.when ?? [], why: l.why ?? null, added: l.added, checked: l.checked ?? null, shared: !!l.shared, auto: !!l.auto, outdated: l.outdated ?? null, reconsider: l.reconsider ?? null, usage: l.usage ?? null, confidence: confidence(l, c) })),
    changes: readLog('lessons', cwd).slice(-30).reverse(),
    answers: answers(cwd, '', c).map((a) => ({ id: a.id, question: a.question, answer: a.answer, state: a.state, added: a.added, sources: a.sources.map((s) => `${s.path}:${s.at ?? s.from}`) })),
    decisions: Object.values(load('reasoning', { items: {} }, cwd).items ?? {}).slice(-30).reverse().map((d) => { const r = d.rounds?.at(-1)?.draft; return { key: d.key, question: d.question, level: d.level, at: d.at, settled: !!d.settled, choice: r?.choice ?? null, because: r?.because ?? null, failures: (d.failures ?? []).length } }),
  }
}
/** What the owner had to say again. Read anew each time; the page writes nothing down. */
export function debt(cwd = ROOT, c = config()) {
  const r = scan(cwd, c, { keep: false })
  if (!r) return { read: false }
  const row = (t) => ({ id: t.id, text: t.text, times: t.times, units: t.units, last: t.last, meant: t.meant, cause: t.word, why: t.why, next: t.next })
  const sure = r.effects.filter((e) => e.prevented !== null)
  return {
    read: true, days: r.days, messages: r.messages, units: r.units, again: r.again, answers: r.answers, trend: r.trend,
    list: open(r).filter((t) => t.text).slice(0, 30).map(row), limits: r.themes.filter((t) => t.word === 'limit').map(row), kinds: r.kinds.map((k) => ({ kind: k.kind, times: k.times, advice: k.advice, ends: k.ends })),
    wishes: r.effects.map((e) => ({ id: e.id, lesson: e.lesson, when: e.when, until: e.until, over: e.over, old: e.old, word: e.word, before: e.before, after: e.after, prevented: e.prevented })),
    conflicts: r.conflicts.map((x) => ({ older: x.older.text, newer: x.newer.text, say: x.say })),
    // null: nobody can say. Never 0, which would be a result.
    prevented: sure.length ? sure.reduce((n, e) => n + e.prevented, 0) : null,
  }
}

export function improvement(cwd = ROOT, c = config()) {
  const s = load('evolution', {}, cwd)
  const items = Object.values(s.items ?? {})
  const attempts = readLog('attempts', cwd)
  const full = { items: {}, noted: [], ...s, items: Object.fromEntries(items.map((x) => [x.id, { trials: [], history: [], versions: [], ...x }])) }
  const seen = (x) => { try { const b = behaviour(x, attempts, c); return { verdict: b.verdict, text: told(b), with: b.tried?.tasks ?? null, without: b.base?.tasks ?? null, metrics: b.metrics ?? [] } } catch { return null } }
  return {
    limits: { ...c.evolution }, engine: (() => { try { return engine(full, attempts, cwd, c) } catch (error) { return [`its summary could not be read: ${error.message}`] } })(), judgement: judged(attempts),
    weaknesses: look(cwd, c).slice(0, 30).map((o) => ({ id: o.id, kind: o.kind, target: o.target ?? null, what: o.what, why: o.why ?? null, tasks: o.tasks ?? null, evidence: (o.evidence ?? []).slice(0, 8) })),
    items: Object.values(full.items).map((x) => {
      const v = x.versions.at(-1)
      const active = x.history.some((h) => h.to === 'active')
      return { id: x.id, kind: x.kind, name: x.name, target: x.target ?? null, state: x.state, what: x.what, why: x.why ?? v?.why ?? null, change: settingOf(x) ? `${v?.base} -> ${v?.text}` : null, versions: x.versions.length, evidence: (x.evidence ?? []).slice(0, 10), tasks: x.tasks ?? null, trials: x.trials.length, result: x.trials.length || active ? seen(x) : null, yardstick: x.yardstick ? { minTrials: x.yardstick.minTrials, maxChance: x.yardstick.maxChance } : null, history: x.history, rollback: x.state === 'active' ? `node .ai-kit/evolve.mjs rollback ${x.id} --why "..."` : null }
    }),
    advice: advise(cwd, c),
  }
}
export function experiments(cwd = ROOT, c = config()) {
  const now = load('experiment', null, cwd)
  const some = readLog('attempts', cwd).length > 0
  const text = (work) => { if (!some) return []; try { return String(work()).split('\n').map((l) => l.trim()).filter(Boolean) } catch (error) { return [`could not be read: ${error.message}`] } }
  return {
    open: now && { objective: now.objective, started: now.started, round: now.round, jobs: now.jobs?.length ?? 0, done: now.jobs?.filter((j) => j.result).length ?? 0 },
    list: readLog('experiments', cwd).slice(-40).reverse().map((e) => ({ id: e.id, at: e.at, objective: e.objective, name: e.name, kind: e.kind, verdict: e.verdict, why: e.why, decision: e.decision ?? null, hypotheses: e.hypotheses ?? [], pairs: e.pairs ?? null, metrics: (e.metrics ?? []).map(({ name, with: w, without, n, word, chance }) => ({ name, with: w, without, n, word, chance })), tokens: e.tokens ?? e.cost?.tokens ?? null })),
    methods: text(() => experiment(['methods'], cwd, c)), trend: text(() => evaluate(['trend'], cwd, c)),
    loops: readLog('loops', cwd).slice(-20).reverse().map((l) => ({ at: l.at, goal: l.goal, from: l.from ?? null, to: l.to ?? null, rounds: l.rounds ?? null, helped: l.helped ?? null })),
  }
}
export function skills(cwd = ROOT) {
  const attempts = readLog('attempts', cwd)
  const items = Object.values(load('evolution', {}, cwd).items ?? {})
  return { list: installed(cwd).map((s) => {
    const used = lastOf(attempts).filter((a) => a.skills?.includes(s.name))
    return { name: s.name, description: s.description, manual: s.manual, kit: KIT_SKILLS.has(s.name), size: s.text.length, used: used.length, done: used.filter((a) => a.state === 'done').length, first: used.filter((a) => tried(a).first).length, history: items.filter((x) => x.name === s.name || x.target === s.name).flatMap((x) => (x.history ?? []).map((h) => ({ at: h.at, to: h.to, why: h.why, by: x.kind }))) }
  }), said: lastOf(attempts).filter((a) => a.skills?.length).length, tasks: lastOf(attempts).length }
}

/* ---------- The system ---------- */

const week = (at) => { const d = new Date(at); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10) }
export function analytics(cwd = ROOT, c = config()) {
  const all = lastOf(readLog('attempts', cwd))
  const ended = all.filter((a) => ['done', 'blocked'].includes(a.state))
  const weeks = {}
  for (const a of ended) { const w = weeks[week(a.at)] ??= { done: 0, blocked: 0, first: 0, minutes: 0 }; w[a.state === 'done' ? 'done' : 'blocked']++; if (tried(a).first) w.first++; w.minutes += a.minutes ?? 0 }
  const runs = readLog('runs', cwd)
  let used = null
  // The app's own records of the sessions: their format is not documented, so they are a sign and no account.
  try { const s = existsSync(sessionsDir(cwd)) ? sessions(cwd, 14) : null; used = s && { days: 14, sessions: s.sessions, output: s.output, input: s.input, agents: s.agentTokens, wall: s.wall, person: s.person, model: s.model, tools: s.tools, calls: s.calls, failed: s.failed, habits: Object.values(s.habits ?? {}) } } catch { /* unreadable */ }
  const kinds = {}
  for (const a of ended) { const k = kinds[a.kind] ??= { tasks: 0, done: 0, first: 0, minutes: [] }; k.tasks++; if (a.state === 'done') k.done++; if (tried(a).first) k.first++; if (a.minutes >= 1) k.minutes.push(a.minutes) }
  const cost = checkCost(runs, { parallel: c.verify.parallel })
  return {
    totals: { tasks: ended.length, done: ended.filter((a) => a.state === 'done').length, first: ended.filter((a) => tried(a).first).length, rejected: all.filter((a) => a.state === 'rejected').length, waited: all.filter((a) => a.needs).length },
    weeks: Object.entries(weeks).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-16).map(([from, w]) => ({ from, ...w })),
    kinds: Object.entries(kinds).map(([kind, k]) => ({ kind, tasks: k.tasks, done: k.done, first: k.first, minutes: k.minutes.length ? k.minutes.sort((a, b) => a - b)[k.minutes.length >> 1] : null })).sort((a, b) => b.tasks - a.tasks),
    sizes: ended.filter((a) => a.expected && a.minutes >= 1).slice(-60).map((a) => ({ id: a.id, title: a.title, expected: a.expected, minutes: a.minutes, state: a.state })),
    checks: { runs: cost.runs, seconds: Math.round(cost.ran ?? 0), saved: Math.round(cost.saved ?? 0), list: (cost.list ?? []).map((x) => ({ name: x.name, seconds: x.seconds, runs: x.runs, fails: x.fails })) },
    autopilot: readLog('autopilot', cwd).slice(-30).reverse().map((r) => ({ at: r.at, mode: r.mode, minutes: r.minutes, done: r.done, blocked: r.blocked, rejected: r.rejected, lines: r.lines, stop: r.stop })), used,
  }
}
export function settings(cwd = ROOT) {
  const own = parse(join(cwd, CONFIG_PATH)) ?? {}
  const wrong = badSettings(own)
  const c = wrong.length ? DEFAULTS : merge(DEFAULTS, own)
  const rows = (value, base, mine, path = '') => Object.entries(base).flatMap(([k, d]) => {
    const name = path ? `${path}.${k}` : k
    if (d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).length) return rows(value[k], d, mine?.[k], name)
    return [{ name, value: value[k], usual: d, own: mine !== undefined && mine !== null && Object.hasOwn(mine, k) }]
  })
  const hooks = parse(join(cwd, '.claude/settings.json'))?.hooks ?? {}
  return {
    file: CONFIG_PATH, wrong, rows: rows(c, DEFAULTS, own),
    hooks: Object.entries(hooks).flatMap(([event, list]) => list.map((h) => ({ event, matcher: h.matcher ?? 'all', count: h.hooks?.length ?? 0 }))),
    closed: ['Pushing, merging and publishing are never done by a run', 'Gates, hooks, settings and CLAUDE.md cannot be changed by a run', 'Private files are neither read by research nor committed', 'A start, a longer budget, accepted ideas and activated skills need your yes in Claude Code or in your own terminal'],
  }
}

/** Every part the page can ask for. */
export const SECTIONS = { now, discoveries, spec, tasks, agents, project, memory, debt, improvement, experiments, skills, analytics, settings, capabilities, evolution: evolutionOf }
export function section(name, cwd = ROOT, id = undefined) {
  if (!Object.hasOwn(SECTIONS, name)) throw new Error(`there is no part "${name}": ${Object.keys(SECTIONS).join(', ')}`)
  // Damaged settings must not take the page away: it is the place where one sees that they are damaged.
  let c = DEFAULTS
  try { c = config(cwd) } catch { /* shown under settings and health */ }
  return clean({ part: name, at: new Date().toISOString(), data: SECTIONS[name](cwd, c, id) }, name === 'spec' ? 20_000 : LONG)
}
/** Changes when a record of the kit does. Cheap enough to ask for every few seconds. */
export function stamp(dir) { try { return ['', '/autopilot.json', '/autopilot-steps', '/attempts.jsonl', '/evolution.json', '/opportunities.json'].map((f) => { try { return Math.round(statSync(`${dir}${f}`).mtimeMs) } catch { return 0 } }).join('-') } catch { return '' } }
