#!/usr/bin/env node
// Learns from what happened here: reads the records the other scripts write anyway - tasks, attempts, checks,
// reviews, decisions, answers of the owner - and puts what is worth keeping into memory.mjs. It runs by itself
// at a session start, in discovery and between the tasks of a run. Nothing is read from conversations.
// One event is an observation; a pattern needs separate tasks. What worked at once teaches nothing.
//   node .ai-kit/experience.mjs            what was learned now, and which failures come back
//   node .ai-kit/experience.mjs skills     what comes back often enough to become a skill (data, writes none)
//   node .ai-kit/experience.mjs effect     what became of the tasks that were given lessons
import { backlog } from './backlog.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { proposals, repeated } from './learn.mjs'
import { confidence, lessons, put, replace } from './memory.mjs'
import { depth } from './improve.mjs'
import { alike, chosenOf, doubts } from './reason.mjs'
import { wording } from './skills.mjs'
import { cli, load, locked, options, readLog, save } from './state.mjs'

const MOST = 25
const short = (t, n = 110) => { const s = (t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const placesOf = (files) => [...new Set((files ?? []).map((f) => f.replace(/^new:/, '').replaceAll(',', '')))].slice(0, 8)
const told = (text) => (text ?? '').trim().split(/\s+/).length >= 4

/** What kind of failure comes back usually means for the way of working, not for the one change. */
export const STRATEGY = {
  limit: 'look first which files the goal needs; if one of them is closed, block at once',
  dependency: 'look at what is installed before you design anything',
  size: 'plan the smallest part that is useful alone, before the first change',
  gate: 'read what the checks count before you touch a test or a threshold',
  criterion: 'run the criterion first and see what really happens; name the cause before you change code',
  checks: 'find out who uses the place (where.mjs) and run their tests before "done"',
}
const triesOf = (attempts) => attempts.flatMap((a) => (a.tries ?? []).filter((t) => t.failed).map((t) => ({ ...t, id: a.id, title: a.title, kind: a.kind, files: placesOf(a.files), at: a.at })))
/**
 * Failures grouped by what failed and where. One task, however often it tried, is one: "isolated". The same kind
 * of failure at one place in two tasks, or in one kind of work in three, is "recurring".
 */
export function patterns(attempts) {
  const groups = new Map()
  const add = (key, at, t) => { const g = groups.get(key) ?? groups.set(key, { ...at, type: t.type, tasks: new Set(), tries: [], last: '' }).get(key); g.tasks.add(t.id); g.tries.push(t); if (t.at > g.last) g.last = t.at }
  for (const t of triesOf(attempts).filter((x) => x.type && x.type !== 'other')) {
    for (const f of t.files) add(`${t.type}\0${f}`, { place: f }, t)
    add(`${t.type}\0kind:${t.kind}`, { kind: t.kind }, t)
  }
  // Every task of a kind at one place says something about the place and nothing about the kind.
  const onePlace = (g) => g.kind && [...groups.values()].some((p) => p.place && p.type === g.type && p.tasks.size === g.tasks.size && [...g.tasks].every((id) => p.tasks.has(id)))
  return [...groups.values()].filter((g) => !onePlace(g)).map((g) => ({ ...g, tasks: [...g.tasks], word: g.tasks.size >= (g.place ? 2 : 3) ? 'recurring' : 'isolated', strategy: STRATEGY[g.type] }))
    .sort((a, b) => b.tasks.length - a.tasks.length || (b.last > a.last ? 1 : -1))
}
/**
 * This failure, compared with earlier ones: the same message in slightly other words, or the same kind at the same
 * place. @returns what was tried then, what finally worked, and whether it is a pattern. null when it is new.
 */
export function recall({ id, files = [], kind, failed, type }, attempts = readLog('attempts')) {
  const places = placesOf(files)
  const like = (t) => alike(t.failed, failed, 0.6) || (type && type !== 'other' && t.type === type && t.files.some((f) => places.includes(f)))
  const before = triesOf(attempts).filter((t) => t.id !== id && like(t))
  if (!before.length) return null
  const solved = attempts.filter((a) => a.state === 'done' && before.some((t) => t.id === a.id))
  const pattern = patterns([...attempts, { id: id ?? 'now', title: '', kind, files, at: new Date().toISOString(), tries: [{ did: '', failed, type }] }]).find((p) => p.type === type && p.word === 'recurring' && (p.kind === kind || places.includes(p.place)))
  return { tasks: [...new Set(before.map((t) => t.id))], tried: before.slice(-5).map(({ did, failed: f }) => ({ did, failed: f })), worked: solved.slice(-2).map((a) => a.choice ?? a.tries.at(-1)?.did).filter(Boolean), pattern: pattern ? { word: 'recurring', strategy: wording(`strategy:${type}`, pattern.strategy, id) } : { word: 'isolated' } }
}
export const recallText = (r) => !r ? '' : [
  `SEEN BEFORE in ${r.tasks.length} other task(s) (${r.pattern.word}${r.pattern.word === 'recurring' ? ': the way of working is the problem, not this one change' : ''}).`,
  ...r.tried.map((t) => `- did not work: ${short(t.did)} -> ${short(t.failed)}`), ...r.worked.map((w) => `- worked in the end: ${short(w, 200)}`),
  r.pattern.strategy ? `Another strategy: ${r.pattern.strategy.replace(/\.$/, '')}.` : '',
].filter(Boolean).join('\n')
/** What earlier work of this kind says about how much thinking it needs. Counted over separate tasks. */
export function experienceWith(x, attempts = readLog('attempts')) {
  const places = placesOf(x.files)
  const recurring = patterns(attempts).filter((p) => p.word === 'recurring' && (p.kind === x.kind || places.includes(p.place)))
  const same = attempts.filter((a) => a.kind === x.kind && ['done', 'blocked'].includes(a.state)).slice(-10)
  const easy = same.filter((a) => a.state === 'done' && a.tries?.length === 1 && a.level && a.level !== 'direct' && a.lines <= 20)
  const d = depth(x.kind, attempts)
  return { recurring: recurring.map((p) => p.type).filter((t, i, all) => all.indexOf(t) === i), calm: (easy.length >= 3 && easy.length === same.length) || d?.say === 'less', ...(d?.say === 'more' ? { deeper: d.why } : {}) }
}

/** Records out of one finished task. Success at the first try and a plain refusal leave none. */
export function fromAttempt(a, item = null) {
  const out = []
  const source = `task ${a.id}`
  const when = placesOf(a.files)
  const tries = a.tries ?? []
  const failures = tries.filter((t) => t.failed)
  const last = tries.at(-1)
  if (!when.length) when.push(`kind:${a.kind}`)
  const about = { when, source, auto: true, kind: 'experience' }
  if (a.state === 'done' && failures.length) out.push({ ...about, lesson: `${short(a.title, 70)}: what worked was ${short(a.choice ?? last.did, 150)}`, why: `${source}: before that "${short(failures.at(-1).did, 70)}" failed (${short(failures.at(-1).failed, 70)})${a.cause ? `; cause: ${short(a.cause, 90)}` : ''}`, worked: last.did })
  // With a cause it says why. Without one, it only says that it happened.
  if (a.state !== 'done') for (const t of failures.slice(-2)) out.push({ ...about, lesson: `${short(t.did, 140)} - did not work for: ${short(a.title, 80)}`, why: `${source}: ${short(t.failed, 120)}${a.cause ? `; cause: ${short(a.cause, 90)}` : '; nobody found the cause'}`, tried: t.did })
  if (a.state === 'done' && item) out.push(...fromDecision(item, source))
  return out
}
/** Records out of a settled decision: the choice with what would reopen it, what was proved, what was false. */
export function fromDecision(item, source = `decision ${item.key}`) {
  const d = (item.rounds.at(-1) ?? item.earlier?.at(-1))?.draft
  if (!d) return []
  const when = placesOf(item.files)
  if (!when.length) when.push(short(item.question, 60).replaceAll(',', ' '))
  const about = { when, source, auto: true }
  const out = []
  const others = d.options.filter((o) => o.name !== d.choice)
  if (item.level === 'advanced' && others.length) out.push({ ...about, kind: 'decision', lesson: `${short(item.question, 90)}: ${short(chosenOf(item)?.how, 180)}`, why: `${short(d.because, 130)}; not: ${short(others.map((o) => `${o.name}${o.against ? ` (${o.against})` : ''}`).join(', '), 130)}`, reconsider: short(doubts(item).map((a) => `not true: ${a.text}`).join('; ') || d.fails, 150) })
  // A quote shows that a line exists, and not that the sentence follows from it: learned by itself, this stays an
  // observation, and it ends with the line. From work that went smoothly it would be a triviality.
  const hard = item.level === 'advanced' || item.failures?.length > 0
  for (const a of d.assumptions ?? []) {
    if (hard && a.state === 'verified' && a.matters && a.at && told(a.text)) out.push({ ...about, when: [...new Set([...when, ...placesOf([a.at.replace(/:\d+(-\d+)?$/, '')])])], kind: 'project', status: 'observation', lesson: short(a.text, 280), why: `quoted from ${a.at} for ${source}`, proof: { at: a.at, has: a.has } })
    if (a.state === 'contradicted' && told(a.text)) out.push({ ...about, kind: 'project', lesson: `Not true here: ${short(a.text, 270)}`, why: `${source}${a.source ? `: ${short(a.source, 150)}` : ''}` })
  }
  return out
}

/** Commits of a run that somebody took back later, with the reason when one was written. */
function takenBack(attempts, since, cwd) {
  const mine = new Map(attempts.filter((a) => a.state === 'done').flatMap((a) => (a.commits ?? []).map((sha) => [sha, a])))
  if (!mine.size) return []
  return git(['log', '-n', '300', '--format=%H%x00%aI%x00%b%x01'], { cwd, allowFail: true }).split('\x01').flatMap((r) => {
    const [sha, at, body = ''] = r.trim().split('\0')
    const a = mine.get(/This reverts commit ([0-9a-f]{40})/.exec(body)?.[1])
    return a && new Date(at).toISOString() > since ? [{ a, sha, why: body.split('\n').find((l) => l.trim() && !/^(This reverts|Task:|Co-Authored)/.test(l)) ?? '' }] : []
  })
}

/**
 * Takes in what happened since the last time. Every event once: what the owner removed from memory does not come
 * back from an old log. @returns what was put, with refusals.
 */
export function absorb({ cwd = ROOT, c = config(), now = new Date().toISOString() } = {}) {
  const { until = '' } = load('learned', {}, cwd)
  const fresh = (at) => at > until && at <= now
  const attempts = readLog('attempts', cwd)
  const items = load('reasoning', { items: {} }, cwd).items
  const run = load('autopilot', null, cwd)
  const out = []
  for (const a of attempts.filter((x) => fresh(x.at))) {
    out.push(...fromAttempt(a, items[a.id]))
    // An approach that failed once and worked now is no longer something to avoid.
    if (a.state === 'done') for (const l of lessons(cwd, c)) if (l.tried && l.when.some((w) => placesOf(a.files).includes(w)) && alike(l.tried, a.tries?.at(-1)?.did)) replace(l.id, `worked in task ${a.id}`, cwd)
  }
  const tasks = new Set([...attempts.map((a) => a.id), ...(run?.tasks ?? []).map((t) => t.id)])
  for (const item of Object.values(items)) if (item.settled && fresh(item.settled.at) && !tasks.has(item.key)) out.push(...fromDecision(item))
  for (const x of Object.values(load('cases', { cases: {} }, cwd).cases)) if (x.decision?.at && fresh(x.decision.at) && x.decision.confidence !== 'low') {
    const claim = x.claims.find((k) => k.n === x.decision.claim)
    const seen = x.evidence.find((e) => e.claim === x.decision.claim && e.side === 'for')
    if (claim) out.push({ auto: true, kind: 'experience', when: [short(x.question, 60).replaceAll(',', ' ')], source: `case ${x.id}`, lesson: `${short(x.question, 120)} ${short(claim.text, 160)}`, why: `case ${x.id}, ${x.decision.confidence} confidence${seen ? `: ${short(seen.text, 150)} (${short(seen.source, 60)})` : ''}` })
  }
  for (const p of patterns(attempts)) if (p.word === 'recurring' && fresh(p.last)) out.push({ auto: true, kind: 'experience', when: [p.place ?? `kind:${p.kind}`], sources: p.tasks.map((id) => `task ${id}`), pattern: p.type, lesson: `${p.place ?? `Work of the kind ${p.kind}`}: failures of the type "${p.type}" come back, so ${p.strategy}`, why: `${p.tasks.length} tasks, last: ${short(p.tries.at(-1).failed, 150)}` })
  // Trying until a test passes is how work is done. Coming back on another branch or another day is a pattern.
  const runs = readLog('runs', cwd)
  for (const g of repeated(runs)) if (fresh(g.last) && (g.tasks >= 2 || g.days >= 3)) out.push({ auto: true, kind: 'experience', when: g.files.length ? g.files : [g.signature.split(':')[0]], sources: [...g.branches].slice(0, 5).map((b) => `branch ${b}`), lesson: `This comes back: ${short(g.signature, 180)}`, why: `${g.times} states of the code on ${g.tasks} branch(es) and ${g.days} day(s), last ${g.last.slice(0, 10)}; the common cause is not known` })
  const audits = readLog('audits', cwd)
  if (audits.some((a) => fresh(a.at)) || runs.some((r) => fresh(r.at))) for (const p of proposals({ runs, audits, commits: [], known: [] })) {
    if (p.kind === 'repeated review finding' && audits.some((a) => fresh(a.at) && a.verdict === 'REJECT' && a.findings?.some((f) => f.includes(p.files[0])))) out.push({ auto: true, kind: 'experience', when: p.files, source: `reviews until ${now.slice(0, 10)}`, lesson: `${p.files[0]}: reviews reject changes here again and again, last: ${short(p.evidence.split(' | ').at(-1), 170)}`, why: p.what })
    if (p.kind === 'unstable check' && runs.some((r) => fresh(r.at) && p.what.startsWith(`${r.failed} `))) out.push({ auto: true, kind: 'project', when: [p.what.split(' ')[0]], source: `runs until ${now.slice(0, 10)}`, lesson: `${p.what}: run it again before you look for the cause in the change`, why: `recorded runs, ${p.evidence}` })
  }
  for (const l of readLog('loops', cwd)) if (fresh(l.at) && l.helped) out.push({ auto: true, kind: 'experience', when: ['kind:performance', short(l.goal, 60).replaceAll(',', ' ')], source: `loop ${l.at}`, lesson: `${short(l.goal, 90)}: ${short(l.helped, 150)}`, why: `measured: ${l.from} -> ${l.to}${l.useless?.length ? `; brought nothing: ${short(l.useless.join('; '), 150)}` : ''}` })
  for (const e of readLog('experiments', cwd)) if (fresh(e.at) && e.verdict !== 'inconclusive') out.push({ auto: true, kind: 'experience', when: [short(e.name, 60).replaceAll(',', ' '), e.kind], source: `experiment ${e.id}`, lesson: `${e.verdict === 'improved' ? 'Helped' : 'Did not help'}, ${short(e.name, 50)}: ${short(e.hypotheses.at(-1), 180)}`, why: short(`${e.verdict} in ${e.pairs} pairs of tasks: ${e.why}`, 250) })
  for (const p of readLog('plans', cwd)) if (fresh(p.at)) for (const why of (p.why ?? []).filter(told).slice(0, 2)) out.push({ auto: true, kind: 'experience', when: [short(p.goal, 60).replaceAll(',', ' ')], source: `plan ${p.at}`, lesson: `Planning "${short(p.goal, 90)}": ${short(why, 180)}`, why: 'the plan had to be changed for it' })
  const kept = backlog(cwd)
  for (const [id, d] of Object.entries(kept.decisions)) if (d.state === 'dismissed' && fresh(d.at) && told(d.why)) out.push({ auto: true, kind: 'decision', when: placesOf(d.files).length ? placesOf(d.files) : [`kind:${d.kind}`], source: `entry ${id}`, lesson: `Decided against: ${short(d.title ?? d.kind, 200)}`, why: short(d.why, 280), reconsider: 'this reason no longer holds' })
  for (const kind of new Set(Object.values(kept.decisions).map((d) => d.kind))) {
    const answers = Object.entries(kept.decisions).filter(([, d]) => d.kind === kind && d.by !== 'run' && d.state !== 'blocked')
    if (answers.length >= 5 && answers.every(([, d]) => d.agreed && d.state !== 'dismissed') && answers.some(([, d]) => fresh(d.at))) out.push({ auto: true, kind: 'experience', when: [`kind:${kind}`], sources: answers.map(([id]) => `entry ${id}`), lesson: `The owner agreed to every entry of the kind ${kind}: offer to add it to autonomy.kinds, which only they can change, rather than asking each time`, why: `${answers.length} answers, none against` })
  }
  for (const { a, sha, why } of takenBack(attempts, until, cwd)) {
    out.push({ auto: true, kind: 'experience', when: placesOf(a.files), source: `task ${a.id}`, lesson: `${short(a.title, 120)}: passed every check and was taken back afterwards, so ask what the checks did not see`, why: `${sha.slice(0, 8)} reverts it${why ? `: ${short(why, 180)}` : '; no reason is written'}` })
    if (kept.decisions[a.id]?.state === 'done') locked('opportunities', cwd, () => { const last = backlog(cwd); last.decisions[a.id] = { ...last.decisions[a.id], state: 'dismissed', by: undefined, why: short(why || 'was built and taken back afterwards', 200), at: now }; save('opportunities', last, cwd) })
  }
  const used = new Map()
  for (const a of attempts.filter((x) => x.state === 'done')) for (const s of a.skills ?? []) { const key = `${s}\0${a.kind}`; used.set(key, [...(used.get(key) ?? []), a]) }
  for (const [key, all] of used) { const [skill, kind] = key.split('\0'); if (all.length >= 2 && all.some((a) => fresh(a.at))) out.push({ auto: true, kind: 'experience', skill, when: [`kind:${kind}`], sources: all.map((a) => `task ${a.id}`), lesson: `The skill ${skill} was used in work of the kind ${kind} that was kept`, why: `${all.length} tasks; whether it would have gone as well without is not known` }) }
  const done = out.slice(0, MOST).map((l) => put(l, { cwd, c }))
  save('learned', { until: now }, cwd)
  return done
}

/**
 * For a later phase that improves skills: what came back in separate tasks, with its examples. Data for a person or
 * a program to judge; nothing here writes, changes or installs a skill.
 */
export const skillCandidates = (list = lessons(), c = config()) => ({
  version: 1, candidates: list.filter((l) => l.kind === 'experience' && !l.outdated && !l.disputes?.length && (l.sources?.length ?? l.seen) >= 3 && confidence(l, c) >= 0.6)
    .map((l) => ({ id: l.id, lesson: l.lesson, when: l.when, why: l.why, ...(l.skill ? { extends: l.skill } : {}), confidence: confidence(l, c), evidence: l.sources ?? [], usage: l.usage })),
})
/** Counts and nothing more: the tasks with and without lessons were different tasks. */
export function effect(attempts = readLog('attempts'), list = lessons()) {
  const group = (has) => { const all = attempts.filter((a) => !!a.lessons?.length === has && ['done', 'blocked'].includes(a.state)); return `${all.filter((a) => a.state === 'done' && a.tries?.length === 1).length} of ${all.length} accepted at the first try` }
  return [`tasks given lessons: ${group(true)}`, `tasks without: ${group(false)}`, 'These were different tasks, so this is no proof that lessons help.',
    ...list.filter((l) => l.usage.given).map((l) => `${l.id}: given ${l.usage.given}, helped ${l.usage.helped}, misled ${l.usage.misled}  ${short(l.lesson)}`)].join('\n')
}
export function main(argv, cwd = ROOT, c = config()) {
  const o = options(argv, { flags: ['json'] })
  const news = absorb({ cwd, c })
  if (o._[0] === 'skills') return JSON.stringify(skillCandidates(lessons(cwd, c), c), null, 1)
  if (o._[0] === 'effect') return effect(readLog('attempts', cwd), lessons(cwd, c))
  if (o._.length) throw new Error('commands: (none), skills, effect')
  const back = patterns(readLog('attempts', cwd))
  if (o.json) return JSON.stringify({ learned: news, patterns: back.map(({ tries, ...p }) => p) }, null, 1)
  return [...news.map((r) => (r.did === 'refused' ? `refused: ${r.text}` : r.text)), ...back.filter((p) => p.word === 'recurring').map((p) => `recurring: ${p.type} at ${p.place ?? `kind ${p.kind}`}, ${p.tasks.length} tasks. ${p.strategy}`)].join('\n') || `nothing new; ${lessons(cwd, c).length} records, no failure comes back`
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
