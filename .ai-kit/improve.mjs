// What the finished tasks say about the way of working itself: looked back on one by one, added up over separate
// tasks, and turned into the smallest change that could help. A part of evolve.mjs, which keeps the one list of
// changes and moves them; nothing here writes. All of it is counted from records, none of it is an opinion.
import { PARTS } from './judgement.mjs'
import { median } from './compare.mjs'
import { DEFAULTS, ROOT, config, git, globPattern, merge } from './lib.mjs'
import { alike } from './reason.mjs'

const short = (t, n = 110) => { const s = (t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const lastOf = (attempts) => [...new Map(attempts.map((a) => [a.id, a])).values()]
export const endedOf = (attempts) => lastOf(attempts).filter((a) => ['done', 'blocked'].includes(a.state)).sort((a, b) => (a.at < b.at ? -1 : 1))
const failedIn = (a) => (a.tries ?? []).filter((t) => t.failed)
const first = (a) => a.state === 'done' && a.tries?.length === 1
const share = (some, all) => (all.length ? some.length / all.length : 0)
/** More changed lines than this are no small change. */
const SMALL = 20

/* ---------- One task ---------- */

/** What tasks of this kind take that went well. null while there are too few to say. */
function usual(kind, attempts, except) {
  const all = lastOf(attempts).filter((a) => a.id !== except && a.kind === kind && first(a) && a.minutes >= 0)
  return all.length >= 5 ? Math.max(5, median(all.map((a) => a.minutes))) : null
}
/** Minutes that a task took beyond what its kind usually takes. */
export const lostIn = (a, attempts) => { const u = usual(a.kind, attempts, a.id); return u !== null && a.minutes > 2 * u ? a.minutes - u : failedIn(a).length && u === null ? Math.round((a.minutes ?? 0) * failedIn(a).length / a.tries.length) : 0 }
/** Looking back on one finished task: {well: [], cost: []}. Only what its record shows. */
export function lookBack(a, attempts = [], known = []) {
  const [well, cost] = [[], []]
  const failures = failedIn(a)
  if (first(a) && a.level === 'direct') well.push('done at the first try without a written decision: that was enough')
  if (first(a) && a.level && a.level !== 'direct') (a.lines <= SMALL ? cost : well).push(a.lines <= SMALL ? `${a.level} thinking for ${a.lines} changed lines that worked at once` : `${a.level} thinking, and it worked at the first try`)
  if (a.level === 'direct' && failures.length) cost.push(`begun directly, and ${failures.length} approach(es) failed: it was more than it seemed`)
  const wrong = (a.assumptions ?? []).filter((x) => x.matters && x.state === 'contradicted')
  if (wrong.length) cost.push(`rested on something that was not true: ${short(wrong[0].text, 80)}`)
  const r = a.reading
  if (r?.changed >= 2) (r.hit / r.changed >= 0.5 ? well : cost).push(r.hit / r.changed >= 0.5 ? `the reading list named ${r.hit} of ${r.changed} changed files` : `the reading list missed ${r.changed - r.hit} of ${r.changed} changed files: ${(r.missed ?? []).slice(0, 3).join(', ')}`)
  const unheard = known.filter((l) => !a.lessons?.includes(l.id) && meets(l, a) && failures.some((t) => warned(l, t)))
  if (unheard.length) cost.push(`failed as lesson ${unheard[0].id} describes, which was not handed out`)
  const heard = known.filter((l) => a.lessons?.includes(l.id) && failures.some((t) => warned(l, t)))
  if (heard.length) cost.push(`failed as lesson ${heard[0].id} describes, although it was handed out`)
  if (a.probe?.tried >= 3) (a.probe.caught / a.probe.tried >= 0.8 ? well : cost).push(`the checks noticed ${a.probe.caught} of ${a.probe.tried} deliberate mistakes`)
  if (a.plan?.revisions >= 2) cost.push(`the plan was changed ${a.plan.revisions} times`)
  const u = usual(a.kind, attempts, a.id)
  if (u !== null && a.minutes > 3 * u) cost.push(`${a.minutes} minutes, where work of this kind usually takes ${u}`)
  return { well, cost }
}
export const lookBackText = (r) => [r.cost.length ? `Looking back, this cost effort: ${r.cost.join('; ')}` : '', r.well.length ? `This went well: ${r.well.join('; ')}` : ''].filter(Boolean)

/* ---------- How deep to think ---------- */

/**
 * What tasks of one kind say about how much thinking they need. "more": begun directly, half of them failed first,
 * and thinking before did better. "less": thinking before was for small changes that worked at once.
 */
export function depth(kind, attempts) {
  const all = endedOf(attempts).filter((a) => a.kind === kind && a.level && a.tries?.length).slice(-20)
  const [direct, deep] = [all.filter((a) => a.level === 'direct'), all.filter((a) => a.level !== 'direct')]
  const [p, q] = [share(direct.filter(first), direct), share(deep.filter(first), deep)]
  if (direct.length >= 3 && deep.length >= 3 && p <= 0.5 && q - p >= 0.3) return { say: 'more', why: `begun directly ${direct.filter(first).length} of ${direct.length} worked at the first try, thought through before ${deep.filter(first).length} of ${deep.length}` }
  const idle = deep.filter((a) => first(a) && a.lines <= SMALL && !(a.assumptions ?? []).some((x) => x.state === 'contradicted'))
  if (deep.length >= 5 && share(idle, deep) >= 0.8 && (!direct.length || p >= q)) return { say: 'less', why: `${idle.length} of ${deep.length} written decisions were for at most ${SMALL} lines that worked at once` }
  return null
}

/* ---------- What a lesson does ---------- */

/** The failure that this lesson is about. */
const warned = (l, t) => (l.pattern ? t.type === l.pattern : !!l.tried && alike(l.tried, t.did, 0.6))
const meets = (l, a) => l.when.some((w) => w === '*' || w === `kind:${a.kind}` || (!w.startsWith('kind:') && (a.files ?? []).some((f) => f === w || (/[*?{]/.test(w) && globPattern(w).test(f)))))
/**
 * Whether a lesson changed what came after it: the failure it describes, in fitting tasks that had it and in those
 * that did not. Tasks differ, so "fewer" is a sign; that it came back all the same is a fact.
 */
export function lessonEffect(l, attempts) {
  const fit = endedOf(attempts).filter((a) => meets(l, a))
  const [had, not] = [fit.filter((a) => a.lessons?.includes(l.id)), fit.filter((a) => !a.lessons?.includes(l.id))]
  const back = (list) => list.filter((a) => failedIn(a).some((t) => warned(l, t)))
  const [x, y] = [back(had), back(not)]
  const word = !(l.pattern || l.tried) || had.length < 3 ? 'not known' : x.length >= 2 && share(x, had) >= share(y, not) ? 'did not help' : !x.length && y.length >= 2 && share(y, not) >= 0.3 ? 'fewer since' : 'not known'
  return { word, given: had.length, back: x.length, without: not.length, backWithout: y.length, tasks: x.map((a) => a.id) }
}

/* ---------- Settings that may be tried ---------- */

/**
 * The only settings that can be tried by themselves: how much a task is given to read. None of them is a limit, a
 * check, a permission or a measure. step: the next value. hard: outside of this nobody may allow it.
 */
export const SETTINGS = {
  'context.maxFiles': { step: 2, hard: [2, 20], what: 'files on the reading list of a task' },
  'memory.limit': { step: 1, hard: [1, 12], what: 'lessons handed to a task' },
}
export const valueOf = (name, c) => name.split('.').reduce((v, k) => v?.[k], c)
const withValue = (name, value, c) => { const [part, key] = name.split('.'); return { ...c, [part]: { ...c[part], [key]: value } } }
/**
 * The settings as they stand where changes are merged into: what the owner has agreed to. null when that place is not
 * known here. Where it is, is a setting too, so a branch could name itself: the usual place decides, where it exists.
 */
export function agreed(cwd = ROOT, c = config()) {
  const at = (ref) => merge(DEFAULTS, JSON.parse(git(['show', `${ref}:.ai-kit/config.json`], { cwd, allowFail: true }) || '{}'))
  const there = (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd, allowFail: true }).trim()
  try {
    const usual = [DEFAULTS.base, ...DEFAULTS.guard.mainBranches].find(there)
    if (!usual) return null
    const base = at(usual).base
    // Without a remote, the main branch of this clone is that place.
    return there(base) ? at(base) : base === DEFAULTS.base ? at(usual) : null
  } catch { return null }
}
const range = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isInteger) && v[0] <= v[1]
/** What these settings allow to be tried without asking, within the fixed list and its hard limits. */
export const allowed = (c) => Object.fromEntries(Object.entries(c?.evolution.allow ?? {}).flatMap(([k, v]) => {
  if (k === 'lessons') return v === true ? [[k, true]] : []
  const s = Object.hasOwn(SETTINGS, k) ? SETTINGS[k] : null
  if (!s || !range(v)) return []
  const [low, high] = [Math.max(v[0], s.hard[0]), Math.min(v[1], s.hard[1])]
  return low <= high ? [[k, [low, high]]] : []
}))
/** What may be used in this checkout: allowed here, and agreed to. */
export function permitted(cwd = ROOT, c = config()) {
  const own = allowed(c)
  const theirs = Object.keys(own).length ? allowed(agreed(cwd, c)) : {}
  return Object.fromEntries(Object.entries(own).flatMap(([k, v]) => {
    if (!theirs[k]) return []
    if (k === 'lessons') return [[k, true]]
    const [low, high] = [Math.max(v[0], theirs[k][0]), Math.min(v[1], theirs[k][1])]
    return low <= high ? [[k, [low, high]]] : []
  }))
}
export const settingOf = (x) => (x.kind === 'tune setting' ? x.target.slice(8) : null)
/** Finished tasks on each side before a value is kept. A smaller one always costs less, so "as good" has to be looked at
 * once and late: looking after every task until it seems equal would keep a harmful one far too often. */
export const ENOUGH = 20
/** @returns 'keep', 'drop' or null for: go on. b: what behaviour() counted. */
export function verdictOn(x, b) {
  if (b.base.from !== 'the same time') return null
  if (b.verdict === 'worse' || b.harmed) return 'drop'
  if (b.tried.tasks < ENOUGH || b.base.tasks < ENOUGH) return null
  const m = (name) => b.metrics?.find((y) => y.name === name)
  const lower = ['accepted', 'first'].some((k) => m(k) && m(k).with < m(k).without)
  const better = ['accepted', 'first', 'tries'].some((k) => m(k)?.word === 'better')
  const less = Number(x.versions.at(-1).text) < Number(x.versions.at(-1).base)
  return !lower && (b.verdict === 'improved' && better || less) ? 'keep' : 'drop'
}
/** Whether a value that was tried or kept is still in force: allowed, and the owner has not set another one since. */
export const holds = (x, allow, c) => { const k = settingOf(x); const v = x.versions.at(-1); return !!allow[k] && Number(v.text) >= allow[k][0] && Number(v.text) <= allow[k][1] && valueOf(k, c) === Number(v.base) }
export const withSetting = (x, c) => withValue(settingOf(x), Number(x.versions.at(-1).text), c)

/* ---------- What the tasks have in common ---------- */

/** habits: {key: {sessions, of, text}}, counted from the sessions of this folder. */
export function weaknesses({ attempts = [], known = [], habits = {}, skills = [], repeats = [] }, c = config()) {
  const min = c.evolution.minTasks
  const all = endedOf(attempts)
  const out = []
  const ids = (list) => list.map((a) => `task ${a.id}`)
  /** Often enough, and no exception among those in which it could have been seen. */
  const often = (some, from) => some.length >= min && share(some, from) >= 1 / 3
  const tune = (name, up, some, what, why) => {
    const now = valueOf(name, c)
    const to = Math.min(SETTINGS[name].hard[1], Math.max(SETTINGS[name].hard[0], now + (up ? 1 : -1) * SETTINGS[name].step))
    if (to !== now) out.push({ kind: 'tune setting', target: `setting:${name}`, key: `${now} -> ${to}`, value: to, now, what, evidence: ids(some), tasks: some.length, applies: { all: true }, why, side: name === 'memory.limit' ? 'memory' : 'context' })
  }
  const read = all.filter((a) => a.reading?.changed >= 2 && a.reading.listed > 0)
  const missed = read.filter((a) => a.reading.hit / a.reading.changed < 0.5)
  const wide = read.filter((a) => a.reading.hit === a.reading.changed && a.reading.listed >= 4 * a.reading.hit)
  // A list that was not full did not lack room.
  const full = missed.filter((a) => a.reading.listed >= c.context.maxFiles)
  if (often(full, read)) tune('context.maxFiles', true, full, `the reading list was full and missed more than half of the changed files in ${full.length} of ${read.length} tasks`, 'one of the files left out may be the one that was needed')
  else if (often(wide, read) && share(wide, read) >= 0.7) tune('context.maxFiles', false, wide, `in ${wide.length} of ${read.length} tasks at most a quarter of the reading list was needed, and nothing was missing`, 'what nobody needs is read all the same')
  const unheard = all.filter((a) => failedIn(a).length).filter((a) => known.some((l) => !a.lessons?.includes(l.id) && a.lessons?.length >= c.memory.limit && failedIn(a).some((t) => warned(l, t) && meets(l, a))))
  if (often(unheard, all.filter((a) => failedIn(a).length))) tune('memory.limit', true, unheard, `${unheard.length} tasks failed in a way that a lesson describes which found no place among those handed out`, 'the lesson was there and nobody saw it')
  const told = known.filter((l) => l.usage?.given)
  const n = (k) => told.reduce((s, l) => s + (l.usage[k] ?? 0), 0)
  const given = all.filter((a) => a.lessons?.length)
  // Only where the tasks do say what helped: silence is no answer.
  if (!unheard.length && given.length >= 2 * min && n('given') >= 20 && n('helped') + n('misled') >= min && n('helped') / n('given') < 0.1) tune('memory.limit', false, given, `${n('given')} lessons were handed out, ${n('helped')} helped and ${n('misled')} misled`, 'context that is paid for and seldom used')
  for (const l of known) {
    const e = lessonEffect(l, attempts)
    if (e.word === 'did not help') out.push({ kind: 'drop lesson', target: l.id, key: 'came back', what: `lesson ${l.id} was handed to ${e.given} tasks and the failure it describes came back in ${e.back}: ${short(l.lesson, 90)}`, evidence: e.tasks.map((t) => `task ${t}`), tasks: e.back, why: `without it: ${e.backWithout} of ${e.without}. A test would do what the sentence does not`, side: 'memory', ...(l.auto && !l.confirmed ? {} : { owner: `node .ai-kit/memory.mjs retire ${l.id} --why "..."` }) })
  }
  const improve = (skill, some, what, why, side) => { if (skills.includes(skill)) out.push({ kind: 'improve skill', target: skill, key: side, what, evidence: ids(some), tasks: some.length, applies: { kinds: [...new Set(some.map((a) => a.kind))] }, why, side }) }
  const planned = all.filter((a) => a.plan)
  const changed = planned.filter((a) => a.plan.revisions >= 2)
  if (often(changed, planned)) improve('plan-work', changed, `${changed.length} of ${planned.length} plans had to be changed at least twice`, 'the steps were cut before enough was known', 'task decomposition')
  const thought = all.filter((a) => a.assumptions?.some((x) => x.matters))
  const wrong = thought.filter((a) => a.assumptions.some((x) => x.matters && x.state === 'contradicted'))
  if (often(wrong, thought)) improve('weigh-options', wrong, `${wrong.length} of ${thought.length} decisions rested on something that turned out not to be true`, wrong.slice(-2).map((a) => short(a.assumptions.find((x) => x.matters && x.state === 'contradicted').text, 80)).join(' | '), 'reasoning')
  const probed = all.filter((a) => a.probe?.tried >= 3)
  const blind = probed.filter((a) => a.probe.caught / a.probe.tried < 0.6)
  if (often(blind, probed)) out.push({ kind: 'add check', key: 'probe', what: `in ${blind.length} of ${probed.length} tasks the checks missed more than four in ten deliberate mistakes`, evidence: ids(blind), tasks: blind.length, applies: { files: [...new Set(blind.flatMap((a) => a.files ?? []))].slice(0, 6) }, why: 'a green check says little there', side: 'verification' })
  // The judgement itself: texts that lacked the same, and ideas that were not true when somebody began.
  const ideas = lastOf(attempts).filter((a) => a.idea)
  for (const part of PARTS) {
    const some = ideas.filter((a) => a.missing?.part === part)
    if (often(some, ideas)) improve('improve-codebase', some, `${some.length} of ${ideas.length} task texts lacked the ${part}: ${some.slice(-2).map((a) => short(a.missing.what, 80)).join(' | ')}`, 'the idea was written down before this was known', `task texts, ${part}`)
  }
  const untrue = ideas.filter((a) => a.state === 'rejected')
  if (often(untrue, ideas)) improve('improve-codebase', untrue, `${untrue.length} of ${ideas.length} ideas turned out wrong or not worth it when the work began: ${untrue.slice(-2).map((a) => short(a.why, 80)).join(' | ')}`, 'the evidence was quoted and not followed to its cause', 'discovery')
  // Kept, shown, and the owner had to say it all the same: another sentence would do no more than the first one.
  for (const r of repeats.filter((x) => x.times >= min)) {
    const l = known.find((x) => x.id === r.record)
    if (l || r.rule) out.push({ kind: 'add check', or: ['new skill'], key: `said again ${r.record ?? r.id}`, what: l ? `the owner said it again ${r.times} times although it is kept: ${short(l.lesson, 90)}` : `a sentence in ${r.rule} was said again ${r.times} times (debt.mjs show ${r.id})`, evidence: [l ? `lesson ${l.id}` : r.rule], tasks: r.times, applies: { all: true }, why: 'it is told and not followed', side: 'instructions' })
  }
  for (const [key, h] of Object.entries(habits)) if (h.sessions >= min && h.sessions / h.of >= 1 / 3) out.push({ kind: 'simplify workflow', key: `habit ${key}`, what: `in ${h.sessions} of ${h.of} sessions: ${h.text}`, evidence: [`${h.sessions} sessions`], tasks: h.sessions, why: 'counted in the records of the sessions', owner: 'the kit has the part that avoids it; if it is not used, a line in CLAUDE.md is yours to add', side: 'tool selection' })
  return out
}

/* ---------- Whether improving pays ---------- */

/** Changes that were tried and came to an end, oldest first: {at, name, word, good}. good: it was not for nothing. */
export function outcomes(items, experiments, verdict) {
  const own = items.flatMap((x) => {
    const tried = x.history.some((h) => ['experimental', 'evaluated', 'active'].includes(h.to))
    const end = x.history.at(-1)
    if (['rejected', 'deprecated'].includes(x.state)) return tried && !x.replacedBy ? [{ at: end.at, name: x.name, word: 'taken back or turned down', good: false }] : []
    const v = x.state === 'active' ? verdict(x) : 'not known'
    return v === 'not known' || v === 'inconclusive' ? [] : [{ at: x.history.findLast((h) => h.to === 'active').at, name: x.name, word: { improved: 'better', equivalent: 'as good' }[v] ?? v, good: v !== 'worse' }]
  })
  // An experiment without a candidate of this list. Those with one are counted with it.
  const alone = experiments.filter((e) => !items.some((x) => x.id === e.evolve && ['rejected', 'deprecated', 'active'].includes(x.state))).map((e) => ({ at: e.at, name: e.name, word: { improved: 'better', equivalent: 'no difference', inconclusive: 'no answer' }[e.verdict] ?? e.verdict, good: e.verdict === 'improved' }))
  return [...own, ...alone].sort((a, b) => (a.at < b.at ? -1 : 1))
}
/** After three changes in a row that brought nothing, work goes first: how many more tasks until the next attempt. */
export function resting(ends, attempts, c = config()) {
  const last = ends.slice(-3)
  if (last.length < 3 || last.some((e) => e.good)) return 0
  return Math.max(0, c.evolution.rest - endedOf(attempts).filter((a) => a.at > last.at(-1).at).length)
}
