#!/usr/bin/env node
// One objective that takes more than a branch or a session: milestones, what each rests on, their tasks, and whether the
// work still moves the goal. It keeps no second list of work: a task is done when flow.mjs, autopilot.mjs or the backlog
// says so, and a milestone when its criteria pass. Nothing here starts anything.
//   node .ai-kit/roadmap.mjs                     where it stands, and what comes next
//   node .ai-kit/roadmap.mjs draft "<objective>" a beginning, with entries of the backlog that seem to belong to it
//   node .ai-kit/roadmap.mjs set <file>          {objective, for, success: [{text, check | manual}], budget: {tasks, days, failures}, milestones, notDoing}
//                                                milestone: {id, goal, criteria, after, assumes: [{text, at, has | check | manual}], tasks}
//                                                task: {id, do | entry, files, effort, after, proves}   later milestones may still be without tasks
//   node .ai-kit/roadmap.mjs next                the task whose turn it is, or why there is none
//   node .ai-kit/roadmap.mjs review              runs the checks: what is reached, what no longer holds, what is not needed any more
//   node .ai-kit/roadmap.mjs reached <milestone> [--seen "<what you saw>"]
//   node .ai-kit/roadmap.mjs revise <file> --why "..."     what was learned. Less proof or more budget: agree <file> --why "...", which asks the owner
//   node .ai-kit/roadmap.mjs extend --tasks 5 --days 14 --why "..."     asks the owner
//   node .ai-kit/roadmap.mjs finish [--seen "..."] | history
//   node .ai-kit/roadmap.mjs stop --why "..."     ends it. Asks the owner
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { basisOf, untrue } from './backlog.mjs'
import { tree } from './docs.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { forbidden, unproved, wordsOf } from './memory.mjs'
import { cli, daysSince, hollow, load, locked, log, options, ownersYes, readLog, runCheck, save, shortId } from './state.mjs'
import { ranks } from './team.mjs'

const text = (v) => typeof v === 'string' && v.trim().length > 0
const NAME = 'roadmap'
export const roadmap = (cwd = ROOT) => load(NAME, null, cwd)
const keyOf = (m, t) => `${m.id}.${t.id}`

/** What makes it impossible to follow or to judge. */
export function flaws(r, { ideas = {}, paths = null, c = config() } = {}) {
  const out = []
  if (!text(r?.objective)) return ['objective: what will be different, and for whom']
  if (!text(r.for)) out.push('for: who notices that it was reached')
  if (!r.success?.length) out.push('success: how the owner will see that it was reached')
  const judge = (k, where) => { if (!text(k?.text) || !(text(k.check) || text(k.manual))) out.push(`${where} "${k?.text ?? '?'}" needs a check command, or "manual" with what a person looks at`); else if (text(k.check) && hollow(k.check) === 'it always passes') out.push(`${where} "${k.text}": its command always passes`) }
  for (const k of r.success ?? []) judge(k, 'success')
  for (const [k, max] of [['tasks', 200], ['days', 400], ['failures', 20]]) if (r.budget?.[k] !== undefined && !(Number.isInteger(r.budget[k]) && r.budget[k] >= 1 && r.budget[k] <= max)) out.push(`budget.${k}: 1 to ${max}`)
  if (!r.milestones?.length) return [...out, 'milestones: at least one']
  if (r.milestones.length > 12) out.push('more than 12 milestones: the far ones are guesses, and a guess needs no plan')
  const ordered = (list, where) => {
    const ids = list.map((x) => String(x.id))
    if (ids.some((i) => !/^[\w-]{1,20}$/.test(i)) || new Set(ids).size !== ids.length) { out.push(`${where}: every one needs its own short id`); return }
    for (const x of list) for (const a of x.after ?? []) if (!ids.includes(String(a))) out.push(`${where} ${x.id} waits for ${a}, which does not exist`)
    const left = new Set(ids)
    for (let moved = true; moved;) { moved = false; for (const x of list) if (left.has(String(x.id)) && !(x.after ?? []).some((a) => left.has(String(a)))) { left.delete(String(x.id)); moved = true } }
    if (left.size) out.push(`${where}s wait for each other in a circle: ${[...left].join(', ')}`)
  }
  ordered(r.milestones, 'milestone')
  for (const m of r.milestones) {
    if (!text(m.goal)) out.push(`milestone ${m.id}: goal`)
    if (!m.criteria?.length) out.push(`milestone ${m.id}: criteria`)
    for (const k of m.criteria ?? []) judge(k, `milestone ${m.id}:`)
    for (const a of m.assumes ?? []) if (!text(a?.text) || !(text(a.check) || (text(a.at) && text(a.has)) || text(a.manual))) out.push(`milestone ${m.id}: an assumption needs "text", and "check", "at" with "has", or "manual": how somebody would find out that it is wrong`)
    ordered(m.tasks ?? [], `task of milestone ${m.id}, task`)
    for (const t of m.tasks ?? []) {
      if (!text(t.do) && !text(t.entry)) out.push(`task ${keyOf(m, t)}: "do", or "entry" with an id of the backlog`)
      if (t.entry && !ideas[t.entry]) out.push(`task ${keyOf(m, t)}: the backlog has no ${t.entry}`)
      if (t.effort !== undefined && !(Number.isInteger(t.effort) && t.effort >= 1 && t.effort <= 5)) out.push(`task ${keyOf(m, t)}: effort is 1 to 5`)
      if (paths) for (const f of t.files ?? []) if (!f.startsWith('new:') && !paths.some((p) => p === f || p.startsWith(`${f.replace(/\/$/, '')}/`))) out.push(`task ${keyOf(m, t)}: ${f} does not exist; write new:${f}`)
    }
  }
  if (!(r.milestones.find((m) => !(m.after ?? []).length)?.tasks ?? []).length) out.push('the first milestone needs tasks')
  const bad = forbidden([r.objective, r.for, ...r.milestones.map((m) => m.goal)].join('\n'), c)
  return bad.length ? [...out, ...bad] : out
}

/**
 * The state of each task, read from the records of the work itself. attempts: what flow.mjs and autopilot.mjs wrote.
 * done, failed (closed without a result), open, or gone: rejected, no longer true, or its milestone was reached without it.
 */
export function states(r, { attempts = [], decisions = {}, outdated = [] } = {}) {
  const out = new Map()
  for (const m of r.milestones) for (const t of m.tasks ?? []) {
    const key = keyOf(m, t)
    const mine = attempts.filter((a) => a.at >= r.started && ((a.roadmap === key && a.objective === r.id) || (t.entry && a.id === t.entry)))
    const last = mine.at(-1)
    const said = t.entry ? decisions[t.entry] : null
    // Closed without a result. After a revision the count begins again; the records of the work keep the rest.
    const failures = mine.filter((a) => a.state === 'blocked' && a.at > (r.cleared ?? '')).length
    const state = last?.state === 'done' || said?.state === 'done' ? 'done'
      : t.dropped ? 'gone' : said?.state === 'dismissed' || last?.state === 'rejected' ? 'gone'
        : t.entry && outdated.includes(t.entry) ? 'gone' : m.reached ? 'gone' : 'open'
    out.set(key, { key, milestone: m, task: t, state, failures, paid: paid(mine), why: t.dropped ?? (state === 'gone' ? said?.why ?? last?.why ?? (m.reached ? 'the milestone was reached without it' : 'the backlog no longer finds its evidence') : null), minutes: mine.reduce((n, a) => n + (a.minutes ?? 0), 0) })
  }
  return out
}
export const current = (r) => r.milestones.filter((m) => !m.reached && (m.after ?? []).every((a) => r.milestones.find((x) => String(x.id) === String(a))?.reached))

/** Every piece of work that was closed for this objective, from the records of the work: whatever the plan says now, it was paid for. */
const paid = (list) => list.filter((a) => a.state === 'done' || (a.state === 'rejected' && a.minutes)).map((a) => a.id ?? `${a.roadmap} ${a.at}`)
const wordsIn = (t) => shortId(t.do ?? t.entry ?? '')
const usedIn = (r, st) => new Set([...(r.used ?? []), ...[...st.values()].flatMap((x) => (x.paid.length || x.state !== 'done' ? x.paid : [x.task.entry ?? x.key]))])

/** @returns {task} whose turn it is, or {stop: why} . What could overturn the plan first, then what most waits for. */
export function turn(r, st, now = Date.now()) {
  const all = [...st.values()]
  const spent = { tasks: usedIn(r, st).size, days: daysSince(r.started, now), failures: 0 }
  // Failures in a row, not in all: a long way has some, and three without a success in between say something.
  for (const e of [...(r.trail ?? [])].reverse()) { if (e.state === 'done') break; if (e.state !== 'rejected') spent.failures++ }
  for (const k of ['tasks', 'days', 'failures']) if (spent[k] >= r.budget[k]) return { hard: true, stop: `the budget is used up: ${spent[k]} of ${r.budget[k]} ${k === 'failures' ? 'failures in a row. Something the plan rests on is probably wrong: review, then revise' : k}. More is the owner's to give: extend`, spent }
  const broken = (r.review?.broken ?? []).filter((b) => current(r).some((m) => String(m.id) === b.milestone))
  if (broken.length) return { hard: true, stop: `milestone ${broken[0].milestone} rests on something that is not true: ${broken[0].text} (${broken[0].why}). Revise the way to it first`, spent }
  const here = current(r)
  if (!here.length) return { stop: 'every milestone is reached: finish', spent }
  for (const m of here) {
    const mine = all.filter((x) => x.milestone === m)
    if (!mine.length) return { cut: m, spent }
    const open = mine.filter((x) => x.state === 'open' && x.failures < 3 && (x.task.after ?? []).every((a) => mine.find((y) => String(y.task.id) === String(a))?.state !== 'open'))
    if (!open.length) continue
    const weight = ranks(mine.map((x) => x.task))
    open.sort((a, b) => !!b.task.proves - !!a.task.proves || a.failures - b.failures || weight[b.task.id] - weight[a.task.id])
    return { task: open[0], others: open.slice(1), spent }
  }
  const stuck = all.filter((x) => here.includes(x.milestone) && x.state === 'open')
  return { stop: stuck.length ? `nothing can go on: ${stuck.map((x) => `${x.key} (${x.failures >= 3 ? `failed ${x.failures} times` : 'waits'})`).join(', ')}. Another way, or less: revise` : `the tasks of milestone ${here[0].id} are through: reached ${here[0].id}`, spent }
}

const facts = (cwd) => { const b = load('opportunities', {}, cwd); return { attempts: readLog('attempts', cwd), decisions: b.decisions ?? {}, ideas: b.ideas ?? {} } }
/** Takes in what was closed since the last look, in the order it happened. */
function follow(r, f) {
  const st = states(r, { ...f, outdated: r.review?.outdated ?? [] })
  // Also of tasks that are no longer in the plan: taking one out does not undo that it failed.
  r.entries = { ...r.entries, ...Object.fromEntries([...st.values()].filter((x) => x.task.entry).map((x) => [x.task.entry, x.key])) }
  r.trail = f.attempts.filter((a) => a.at >= r.started).flatMap((a) => { const k = a.objective === r.id ? a.roadmap : r.entries[a.id]; return k ? [{ key: k, state: a.state, at: a.at }] : [] }).filter((e) => e.at > (r.cleared ?? '')).slice(-100)
  r.used = [...new Set([...usedIn(r, st), ...paid(f.attempts.filter((a) => a.at >= r.started && (a.objective === r.id || r.entries[a.id])))])]
  return st
}
const what = (x, ideas) => x.task.do ?? ideas[x.task.entry]?.title ?? x.task.entry
export const beginLine = (x, ideas = {}) => `node .ai-kit/flow.mjs begin ${x.task.entry ?? JSON.stringify(what(x, ideas)).replace(/[`$]/g, '\\$&')} --for ${x.key}${x.task.files?.length && !x.task.entry ? ` --files ${x.task.files.join(',')}` : ''}${x.task.effort && !x.task.entry ? ` --effort ${x.task.effort}` : ''}`

/** One line for the start of a session, or null. */
export function headline(cwd = ROOT) {
  const r = roadmap(cwd)
  if (!r) return null
  const here = current(r)
  const st = [...states(r, { ...facts(cwd), outdated: r.review?.outdated ?? [] }).values()].filter((x) => here.includes(x.milestone))
  return `Objective over several sessions: ${r.objective} - ${r.milestones.filter((m) => m.reached).length} of ${r.milestones.length} milestones reached${here[0] ? `, now "${here[0].goal}" with ${st.filter((x) => x.state === 'done').length} of ${st.filter((x) => x.state !== 'gone').length} tasks done` : ''}`
}
/** Why this task may not be begun now, or null. The same stops as for "next", for whoever does not ask it. */
export function barredTask(r, x, cwd = ROOT) {
  const t = turn(r, follow(r, facts(cwd)))
  if (t.hard) return t.stop
  return current(r).includes(r.milestones.find((m) => m.id === x.milestone.id)) ? null : `milestone ${x.milestone.id} waits for ${(x.milestone.after ?? []).join(', ')}`
}
/** Entries of the backlog that the present milestone needs: a run prefers them. */
export function wanted(cwd = ROOT) {
  const r = roadmap(cwd)
  return r && !turn(r, follow(r, facts(cwd))).hard ? current(r).flatMap((m) => (m.tasks ?? []).map((t) => t.entry).filter(Boolean)) : []
}

function show(r, st, ideas) {
  const mark = { done: 'x', gone: '-', open: ' ' }
  const { spent } = turn(r, st)
  return [
    `${r.objective}  (for ${r.for})`,
    `  used: ${spent.tasks} of ${r.budget.tasks} tasks, ${spent.days} of ${r.budget.days} days, ${spent.failures} failures in a row of ${r.budget.failures}`,
    ...r.success.map((k, i) => `  success: ${k.text}  [${k.check ?? `look: ${k.manual}`}]${r.review ? `  ${r.review.success[i] === true ? 'PASSES' : r.review.success[i] === false ? 'not yet' : 'nobody looked'} on ${r.review.at.slice(0, 10)}` : ''}`),
    ...r.milestones.flatMap((m) => [
      `${m.reached ? '[x]' : current(r).includes(m) ? '[>]' : '[ ]'} ${m.id}. ${m.goal}${m.after?.length && !m.reached ? `  (after ${m.after.join(', ')})` : ''}`,
      ...(m.reached ? [] : [...(m.tasks ?? []).map((t) => { const x = st.get(keyOf(m, t)); return `    [${mark[x.state]}] ${x.key} ${what(x, ideas)}${x.failures && x.state === 'open' ? `  (${x.failures} failed)` : ''}${x.state === 'gone' && x.why ? `  (${x.why})` : ''}` }), ...(m.tasks?.length ? [] : ['    no tasks yet'])]),
    ]),
    ...(r.revisions.length ? [`revised ${r.revisions.length} time(s), last: ${r.revisions.at(-1).why}`] : []),
  ].join('\n')
}
function nextText(r, st, ideas) {
  const t = turn(r, st)
  if (t.stop) return `STOP: ${t.stop}`
  if (t.cut) return `Milestone ${t.cut.id} has no tasks yet: ${t.cut.goal}. Cut it now, with what the last one taught, and "revise --why". Its criteria: ${t.cut.criteria.map((k) => k.text).join('; ')}`
  const idea = t.task.task.entry && ideas[t.task.task.entry]
  return [
    `${t.task.key} ${what(t.task, ideas)}  (milestone: ${t.task.milestone.goal})`,
    t.task.task.proves ? `It comes first because it shows whether this is true: ${t.task.task.proves}. If not, revise before anything is built on it.` : '',
    idea && basisOf(idea) === 'speculative' ? 'Its entry is a bet: do the cheapest test first.' : '',
    `On a branch: ${beginLine(t.task, ideas)}`,
    t.others.length ? `Could also begin: ${t.others.slice(0, 4).map((x) => x.key).join(', ')}` : '',
    r.review && daysSince(r.review.at) < 7 && (r.trail ?? []).filter((e) => e.at > r.review.at && e.state === 'done').length < 3 ? '' : 'It is time to look whether the goal moves: node .ai-kit/roadmap.mjs review',
  ].filter(Boolean).join('\n')
}

/** Runs every check of the objective, of the open milestones and of what they rest on. */
export function review(r, f, { cwd = ROOT, c = config(), outdated = [] } = {}) {
  const run = (k) => (k.check ? runCheck(k.check, { cwd, minutes: 5 }).ok : null)
  const success = r.success.map(run)
  const reached = []
  const broken = []
  for (const m of r.milestones.filter((x) => !x.reached)) {
    const own = (m.criteria ?? []).map(run)
    if (own.length && own.every((x) => x === true)) reached.push(String(m.id))
    for (const a of m.assumes ?? []) if (a.check || a.at) { const why = unproved(a, cwd, c); if (why) broken.push({ milestone: String(m.id), text: a.text, why }) }
  }
  const before = r.review
  const passed = (l) => l.filter((x) => x === true).length
  const moved = !before || passed(success) > passed(before.success) || r.milestones.filter((m) => m.reached).length > before.milestones || reached.length > before.reached.length
  const done = (r.trail ?? []).filter((e) => e.state === 'done').length
  const now = { at: new Date().toISOString(), success, reached, broken, outdated, milestones: r.milestones.filter((m) => m.reached).length, movedAt: moved ? done : before.movedAt, done }
  return now
}
function reviewText(r, now, st, before) {
  const idle = now.done - now.movedAt
  const lost = before ? r.success.filter((_, i) => before.success[i] === true && now.success[i] === false) : []
  return [
    ...r.success.map((k, i) => `${now.success[i] === true ? 'PASS' : now.success[i] === false ? 'NOT YET' : 'LOOK'}  ${k.text}${k.check ? '' : `: ${k.manual}`}`),
    ...lost.map((k) => `LOST  it passed at the last look and does not any more: ${k.text}`),
    ...now.broken.map((b) => `NOT TRUE  milestone ${b.milestone} rests on "${b.text}": ${b.why}. What was planned on it is open again: revise`),
    ...now.reached.map((id) => `the criteria of milestone ${id} pass: reached ${id}. Its open tasks are not needed for it: ${[...st.values()].filter((x) => String(x.milestone.id) === id && x.state === 'open').map((x) => x.key).join(', ') || 'none'}`),
    ...[...st.values()].filter((x) => x.state === 'gone' && !x.milestone.reached).map((x) => `not needed or not possible any more: ${x.key} (${x.why})`),
    ...(now.success.every((x) => x !== false) && now.success.some((x) => x === true) ? ['Every check of the objective passes: finish, whatever is still planned'] : []),
    ...(idle >= 4 ? [`${idle} tasks were finished since the goal last moved. Either they are not what it needs, or the criteria do not see it: say which before the next one`] : []),
    'A person has to look at LOOK lines. Assumptions with "manual" were not checked.',
  ].join('\n')
}

/** What a changed roadmap takes away from the proof or adds to the budget: only the owner agrees to that. */
export function softer(old, next) {
  const out = []
  const of = (list, k) => (list ?? []).some((x) => x.text === k.text && x.check === k.check && x.manual === k.manual)
  for (const k of old.success) if (!of(next.success, k)) out.push(`success "${k.text}" is gone or judged in another way`)
  for (const m of old.milestones.filter((x) => x.reached)) if (!next.milestones.some((x) => String(x.id) === String(m.id))) out.push(`milestone ${m.id} was reached and is gone`)
  for (const k of ['tasks', 'days', 'failures']) if ((next.budget?.[k] ?? old.budget[k]) > old.budget[k]) out.push(`budget.${k} ${old.budget[k]} -> ${next.budget[k]}`)
  if (old.objective !== next.objective) out.push('it is another objective')
  return out
}

function draft(said, cwd, c) {
  const words = wordsOf(said)
  const { ideas, decisions } = facts(cwd)
  const near = Object.values(ideas).filter((x) => !['done', 'dismissed'].includes(decisions[x.id]?.state)).map((x) => ({ x, n: [...wordsOf(`${x.title} ${x.problem} ${x.solution}`)].filter((w) => words.has(w)).length })).filter((y) => y.n > 1).sort((a, b) => b.n - a.n).slice(0, 8).map((y) => y.x)
  return JSON.stringify({
    objective: said, for: '', success: [{ text: '', check: '' }], budget: { ...c.roadmap },
    milestones: [
      { id: 1, goal: 'the riskiest thing is known, and the smallest useful part works', criteria: [{ text: '', check: '' }], assumes: [{ text: '', at: '', has: '' }], tasks: near.length ? near.map((x, i) => ({ id: i + 1, entry: x.id, about: x.title })) : [{ id: 1, do: '', files: [], effort: 2, proves: '' }] },
      { id: 2, goal: '', criteria: [{ text: '', check: '' }], after: [1], tasks: [] },
    ], notDoing: [],
  }, null, 1)
}
export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest)
  const f = facts(cwd)
  if (command === 'draft') { if (!o._.length) throw new Error('draft "<objective>"'); return draft(o._.join(' '), cwd, c) }
  if (command === 'history') return readLog('objectives', cwd).map((x) => `${x.at.slice(0, 10)} ${x.state}: ${x.objective} - ${x.reached} of ${x.milestones} milestones, ${x.tasks} tasks in ${x.days} days, ${x.revisions.length} revisions${x.why ? `; ${x.why}` : ''}`).join('\n') || 'no objective was closed yet'
  const read = () => JSON.parse(readFileSync(o._[0] && o._[0] !== '-' ? resolve(cwd, o._[0]) : 0, 'utf8'))
  const change = (work) => locked(NAME, cwd, () => { const r = roadmap(cwd); if (!r) throw new Error('there is no roadmap; "draft" one, fill it in and "set" it'); const st = follow(r, f); const out = work(r, st); save(NAME, r.closed ? null : r, cwd); return out })
  if (command === 'set') return locked(NAME, cwd, () => {
    if (roadmap(cwd)) throw new Error('there is an objective: "revise" it, "finish" it or "stop" it. Two at once are none')
    const r = read()
    r.budget = { ...c.roadmap, ...r.budget }
    const bad = flaws(r, { ideas: f.ideas, paths: tree(cwd).paths, c })
    for (const k of ['tasks', 'days', 'failures']) if (r.budget[k] > c.roadmap[k]) bad.push(`budget.${k}: ${r.budget[k]}, and roadmap.${k} allows ${c.roadmap[k]}. More is the owner's to give, later with extend or in the settings`)
    if (bad.length) return { text: `it cannot be followed yet:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
    for (const m of r.milestones) { delete m.reached; for (const t of m.tasks ?? []) delete t.dropped }
    const next = { version: 1, ...r, id: shortId(`${r.objective}\0${Date.now()}`), started: new Date().toISOString(), from: git(['rev-parse', 'HEAD'], { cwd, allowFail: true }).trim(), revisions: [], review: null, trail: [] }
    next.review = review(next, f, { cwd, c })
    save(NAME, next, cwd)
    const already = next.success.filter((_, i) => next.review.success[i] === true)
    const st = follow(next, f)
    return [show(next, st, f.ideas), already.length ? `True already, before anything was done, so it proves nothing: ${already.map((k) => k.text).join('; ')}` : '', ...next.review.broken.map((b) => `NOT TRUE  milestone ${b.milestone} rests on "${b.text}": ${b.why}`), nextText(next, st, f.ideas)].filter(Boolean).join('\n')
  })
  if (!command || command === 'show') return change((r, st) => `${show(r, st, f.ideas)}\n\n${nextText(r, st, f.ideas)}`)
  if (command === 'next') return change((r, st) => { const t = turn(r, st); return { text: nextText(r, st, f.ideas), code: t.stop ? 1 : 0 } })
  if (command === 'review') {
    const repo = tree(cwd)
    // The backlog says itself which of its entries are no longer true; asked here only for those that are planned.
    return change((r) => {
      const outdated = r.milestones.flatMap((m) => m.tasks ?? []).filter((t) => t.entry && f.ideas[t.entry] && untrue(f.ideas[t.entry], repo, c).length).map((t) => t.entry)
      const before = r.review
      r.review = review(r, f, { cwd, c, outdated })
      const st = follow(r, f)
      return { text: reviewText(r, r.review, st, before), code: r.review.broken.length ? 1 : 0 }
    })
  }
  if (command === 'reached') return change((r, st) => {
    const m = r.milestones.find((x) => String(x.id) === o._[0])
    if (!m || m.reached) throw new Error(m ? 'it was reached already' : `no milestone ${o._[0] ?? ''}`)
    if (!current(r).includes(m)) throw new Error(`it waits for ${m.after.join(', ')}`)
    const failed = m.criteria.filter((k) => k.check && !runCheck(k.check, { cwd, minutes: 10 }).ok)
    if (failed.length) return { text: `not reached: ${failed.map((k) => `${k.text} (${k.check})`).join('; ')}`, code: 1 }
    const look = m.criteria.filter((k) => !k.check)
    if (look.length && !o.seen) return { text: `Look at: ${look.map((k) => k.manual).join('; ')}. Then: reached ${m.id} --seen "<what you saw>"`, code: 1 }
    const mine = [...st.values()].filter((x) => x.milestone === m)
    m.reached = new Date().toISOString()
    if (o.seen) m.seen = o.seen
    r.cleared = m.reached; r.trail = []
    const left = mine.filter((x) => x.state === 'open')
    return [`reached: ${m.goal}${look.length ? '. Part of it is what somebody saw, not what a command checked' : ''}`, left.length ? `Planned for it and not needed: ${left.map((x) => `${x.key} ${what(x, f.ideas)}`).join('; ')}. If one is still worth doing, it belongs into the backlog or the next milestone` : '', 'What did this teach about the milestones ahead? If something: revise.', nextText(r, follow(r, f), f.ideas)].filter(Boolean).join('\n')
  })
  if (command === 'revise' || command === 'agree') return change((r, st) => {
    if (!o.why) throw new Error('--why: what turned out different')
    const next = read()
    next.budget = { ...r.budget, ...next.budget }
    const bad = flaws(next, { ideas: f.ideas, paths: tree(cwd).paths, c })
    if (bad.length) return { text: `it cannot be followed:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
    const soft = softer(r, next)
    if (soft.length && command === 'revise') throw new Error(`the owner decides this: ${soft.join('; ')}. With their yes: node .ai-kit/roadmap.mjs agree ${o._[0] ?? '<file>'} --why "..."`)
    if (command === 'agree') ownersYes('roadmap', 'agree', o._[0] ?? '', cwd)
    // What is done was done for the words it had. Another task under its id would be done without anybody doing it.
    const taken = next.milestones.flatMap((m) => (m.tasks ?? []).filter((t) => { const x = st.get(keyOf(m, t)); return x && x.state !== 'open' && !x.milestone.reached && (x.task.do !== t.do || x.task.entry !== t.entry) }).map((t) => keyOf(m, t)))
    if (taken.length) throw new Error(`${taken.join(', ')} is closed and would become another task: give the new one its own id`)
    // Failures are forgotten once, for a way that is another one. The second time without a success between is no plan any more.
    const streak = []
    for (const e of [...r.trail].reverse()) { if (e.state === 'done') break; if (e.state !== 'rejected') streak.push(e.key) }
    const words = new Set(next.milestones.flatMap((m) => (m.tasks ?? []).map(wordsIn)))
    const same = [...new Set(streak)].filter((k) => st.get(k) && words.has(wordsIn(st.get(k).task)))
    const again = r.forgiven && !f.attempts.some((a) => a.state === 'done' && (a.objective === r.id || r.entries[a.id]) && a.at > r.forgiven)
    const clear = streak.length && !same.length && !again
    const judged = next.milestones.filter((m) => { const old = r.milestones.find((x) => String(x.id) === String(m.id)); return old && !old.reached && JSON.stringify(old.criteria) !== JSON.stringify(m.criteria) }).map((m) => String(m.id))
    for (const m of next.milestones) { const old = r.milestones.find((x) => String(x.id) === String(m.id)); if (old?.reached) { m.reached = old.reached; if (old.seen) m.seen = old.seen } else delete m.reached }
    Object.assign(r, { objective: next.objective, for: next.for, success: next.success, budget: next.budget, milestones: next.milestones, notDoing: next.notDoing ?? [] })
    r.revisions.push({ at: new Date().toISOString(), why: o.why.slice(0, 300), ...(soft.length ? { owner: soft } : {}), ...(judged.length ? { judged } : {}) })
    if (clear) r.cleared = r.forgiven = new Date().toISOString()
    r.review = review(r, f, { cwd, c, outdated: r.review?.outdated ?? [] })
    const now = follow(r, f)
    return [show(r, now, f.ideas), judged.length ? `Milestone ${judged.join(', ')} is judged in another way than before. The proof of the objective itself is unchanged.` : '', streak.length && !clear ? `The failures still count: ${same.length ? `${same.join(', ')} failed and is planned in the same words` : 'they were forgotten once already, and nothing succeeded since'}` : '', nextText(r, now, f.ideas)].filter(Boolean).join('\n\n')
  })
  if (command === 'extend') return change((r) => {
    const more = Object.fromEntries(['tasks', 'days', 'failures'].filter((k) => o[k] !== undefined).map((k) => [k, Number(o[k])]))
    if (!o.why || !Object.keys(more).length || Object.values(more).some((n) => !(Number.isInteger(n) && n >= 1 && n <= 100))) throw new Error('extend --tasks 5 --days 14 --failures 1 --why "..."')
    ownersYes('roadmap', 'extend', '', cwd)
    for (const [k, n] of Object.entries(more)) r.budget[k] += n
    r.revisions.push({ at: new Date().toISOString(), why: `more budget: ${o.why}`.slice(0, 300), owner: Object.entries(more).map(([k, n]) => `${k} +${n}`) })
    return nextText(r, follow(r, f), f.ideas)
  })
  if (command === 'finish' || command === 'stop') return change((r, st) => {
    const all = [...st.values()]
    const results = command === 'stop' ? [] : r.success.map((k) => ({ ...k, ok: k.check ? runCheck(k.check, { cwd }).ok : null }))
    if (command === 'stop' && !o.why) throw new Error('--why: the next plan learns from it')
    // Ended, it could be set again with less proof and a new budget.
    if (command === 'stop') ownersYes('roadmap', 'stop', '', cwd)
    const no = results.filter((k) => k.ok === false)
    if (no.length) return { text: `not reached:\n${no.map((k) => `- ${k.text} (${k.check})`).join('\n')}\nGo on, or "stop --why"`, code: 1 }
    const look = results.filter((k) => k.ok === null)
    if (look.length && !o.seen) return { text: `Look at: ${look.map((k) => k.manual).join('; ')}. Then: finish --seen "<what you saw>"`, code: 1 }
    log('objectives', { state: command === 'stop' ? 'stopped' : 'reached', id: r.id, objective: r.objective, milestones: r.milestones.length, reached: r.milestones.filter((m) => m.reached).length, tasks: all.filter((x) => x.state === 'done').length, unneeded: all.filter((x) => x.state !== 'done').length, failures: all.reduce((n, x) => n + x.failures, 0), days: daysSince(r.started), revisions: r.revisions.map((x) => x.why), why: o.why, seen: o.seen }, cwd)
    r.closed = true
    return [`${command === 'stop' ? 'stopped' : 'reached'}: ${r.objective}`, ...results.map((k) => `${k.ok ? 'PASS' : 'SEEN'}  ${k.text}`), all.some((x) => x.state === 'open') ? `Planned and not done: ${all.filter((x) => x.state === 'open').map((x) => what(x, f.ideas)).join('; ')}` : '', r.revisions.length ? `It was revised ${r.revisions.length} time(s). What would have shown that earlier? If it will happen again: node .ai-kit/memory.mjs add` : ''].filter(Boolean).join('\n')
  })
  throw new Error('commands: (none), draft, set, next, review, reached, revise, agree, extend, finish, stop, history')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
