#!/usr/bin/env node
// Finds out whether another way of working is better: the same tasks, done with it and without it, by workers who
// know of no comparison, judged by checks that were fixed before. For what a command can measure in the project
// itself - speed, size, a build - use loop.mjs. Nothing is installed or activated here.
// baseline -> hypothesis -> change -> measure -> judge -> keep, refine or reject; a few rounds, one experiment at a time.
//   node .ai-kit/experiment.mjs form [--for <candidate of evolve.mjs>]     what to write
//   node .ai-kit/experiment.mjs plan <file>                fixes tasks, checks, limits and priorities
//   node .ai-kit/experiment.mjs jobs [--json]              what has to be worked on, in any order or at the same time
//   node .ai-kit/experiment.mjs task <n>                   the words for the worker of job n, and nothing else for them
//   node .ai-kit/experiment.mjs enter <n> --dir <folder> [--minutes --tokens --tries --corrections --asked <number>]
//        who does the work or a workflow: also --coordination --integration --verification --manual, in minutes; 0 is an answer
//   node .ai-kit/experiment.mjs review <n> [<file>]        what a reader gets to judge, and their judgement
//   node .ai-kit/experiment.mjs show | refine <file> | decide [--why "..."]
//   node .ai-kit/experiment.mjs methods [--json]           which way of working went well for which kind of task
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ASPECTS, METRICS, REVIEW, judgement, table, weigh } from './compare.mjs'
import { loosens, main as evolve, tested } from './evolve.mjs'
import { commandsIn } from './hooks/guard.mjs'
import { redact } from './integrity.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { alike } from './reason.mjs'
import { cli, load, log, options, readLog, runCheck, save, shortId } from './state.mjs'

export const KINDS = ['skill', 'prompt', 'strategy', 'retrieval', 'specification', 'agent', 'workflow']
/** Where a difference may come from. Named before, so that the next round changes one thing. */
export const LENSES = ['clearer requirements', 'better context', 'better decomposition', 'more useful criteria', 'fewer instructions', 'fitting depth of thinking', 'better choice of skill or agent', 'better use of tools']
/** What working together costs beside the work. Left out, it always looks cheaper than it was. */
const BESIDE = ['coordination', 'integration', 'verification', 'manual']
const text = (v) => typeof v === 'string' && v.trim().length > 0
const short = (t, n = 160) => { const s = redact(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
const minutes = (x) => (Date.now() - Date.parse(x.started)) / 60_000

const FORM = `{
  "objective": "what shall be better, for whom", "hypothesis": "what limits the result now, and why this change answers it",
  "lens": "${LENSES.join(' | ')}",
  "subject": {"evolve": "<candidate>"}  or  {"kind": "${KINDS.join(' | ')}", "name": "...", "baseline": "the present words, empty when there are none", "candidate": "the new ones"},
  "protected": ["words of the baseline that have to stay"],
  "priorities": {"correct": 5, "minutes": 2},
  "rounds": 2, "minutes": 60, "repeats": 1,
  "cases": [
    {"id": "a", "task": "the whole task as a worker gets it, with the files it needs", "checks": ["command that passes in their folder when it was done right"], "base": "folder before any work, where the checks have to fail", "wrong": ["folder with a result that looks right and is not"]},
    {"id": "b", "task": "...", "checks": ["..."], "held": true}
  ]
}
Tasks: like the real ones, not written to suit the change; at least one that it was not made for. Checks: outside of the
folder a worker gets, and they look at the result, not at whether the method was followed. "held" tasks are never
shown as feedback: an improvement that does not show there was learned by heart. ${Object.keys(METRICS).join(', ')} can be weighed.`

const open = (cwd) => load('experiment', null, cwd)
const keep = (x, cwd) => save('experiment', x, cwd)
/** Every word of a check that could name a file, the command itself too, and what stands behind "--config=". */
const wordsIn = (cases) => [...new Set(cases.flatMap((k) => k.checks.flatMap((c) => commandsIn(c).flat())).flatMap((w) => [w, w.slice(w.indexOf('=') + 1)]))]
/** Files that a check names, with their content now: who is measured must not change the measure. */
const sealOf = (cases) => Object.fromEntries(wordsIn(cases).filter((a) => isAbsolute(a) && existsSync(a) && statSync(a).isFile()).map((f) => [f, hash(readFileSync(f))]))
/** What a check reads from the folder of the worker, who can change it. */
const loosely = (cases) => wordsIn(cases).filter((a) => !isAbsolute(a) && /\.\w{1,5}$/.test(a) && /\//.test(a))
function textsOf(subject, cwd) {
  if (!subject.evolve) return { kind: subject.kind, name: subject.name, baseline: subject.baseline ?? '', candidate: subject.candidate }
  const e = JSON.parse(evolve(['export', subject.evolve], cwd))
  if (!['candidate', 'experimental'].includes(e.state)) throw new Error(`${e.name} is ${e.state}; only what is not settled is compared`)
  if (e.static.blockers.length) throw new Error(`${e.name} does not hold up in form: ${e.static.blockers.join('; ')}`)
  return { kind: 'skill', name: e.name, version: e.candidateVersion, baseline: e.baseline ?? '', candidate: e.candidate }
}
/** One job per task, side and repetition, in an order that says nothing. Earlier results of the baseline stay. */
const jobsOf = (x, sides) => x.cases.flatMap((k) => Array.from({ length: x.repeats }, (_, i) => sides.map((side) => ({ case: k.id, repeat: i, side, round: x.round })))).flat().sort((a, b) => (hash(`${x.id}${a.case}${a.repeat}${a.side}${a.round}`) < hash(`${x.id}${b.case}${b.repeat}${b.side}${b.round}`) ? -1 : 1))

export function plan(d, cwd = ROOT, c = config()) {
  const limits = c.experiments
  if (open(cwd)) throw new Error('an experiment is open: "show" it, "decide" ends it. One at a time')
  if (load('autopilot', null, cwd)) throw new Error('a run is open. An experiment begins after it, not inside')
  for (const k of ['objective', 'hypothesis']) if (!text(d[k])) throw new Error(`missing: ${k}\n${FORM}`)
  if (!LENSES.includes(d.lens)) throw new Error(`"lens" is one of: ${LENSES.join(', ')}`)
  const s = d.subject ?? {}
  if (!s.evolve && (!KINDS.includes(s.kind) || !text(s.name) || !text(s.candidate))) throw new Error('"subject" is {"evolve": id} or {"kind", "name", "baseline", "candidate"}')
  const t = textsOf(s, cwd)
  if (t.baseline === t.candidate) throw new Error('both sides are the same')
  const cases = (d.cases ?? []).map((k, i) => ({ id: String(k.id ?? i + 1), task: k.task, checks: (k.checks ?? []).filter(text), held: !!k.held, base: k.base, wrong: [k.wrong ?? []].flat() }))
  if (cases.length < 2 || cases.some((k) => !text(k.task) || !k.checks.length) || new Set(cases.map((k) => k.id)).size !== cases.length) throw new Error('at least two cases, each with its own id, a task and a check')
  const number = (name, top, or) => { const v = d[name] ?? or; if (!(Number.isInteger(v) && v >= 1 && v <= top)) throw new Error(`"${name}" is a whole number up to ${top}`); return v }
  const x = { version: 1, fixed: { maxChance: limits.maxChance, minPairs: limits.minPairs }, started: new Date().toISOString(), objective: short(d.objective, 300), lens: d.lens, subject: { ...(s.evolve ? { evolve: s.evolve } : {}), kind: t.kind, name: t.name }, protected: (d.protected ?? []).filter(text), cases, priorities: { ...limits.priorities, ...d.priorities }, rounds: number('rounds', limits.maxRounds, 1), minutes: number('minutes', limits.maxMinutes, limits.maxMinutes), repeats: number('repeats', 5, 1), round: 1, versions: [] }
  for (const [k, w] of Object.entries(x.priorities)) if (!METRICS[k] || !(w >= 0 && w <= 10)) throw new Error(`"priorities": a number from 0 to 10 for ${Object.keys(METRICS).join(', ')}`)
  x.id = shortId(`${x.started}${x.objective}`)
  propose(x, t, d.hypothesis, cwd, c, d.different)
  if (cases.length * x.repeats * 2 > limits.maxRuns) throw new Error(`${cases.length * x.repeats * 2} jobs; experiments.maxRuns allows ${limits.maxRuns}`)
  const outside = wordsIn(cases).filter((a) => /^\.\.?\/(.*\/)?\.\.\/|^\.\.\//.test(a))
  if (outside.length) throw new Error(`name files outside of the worker's folder by their whole path, or nobody sees when they change: ${outside.join(', ')}`)
  x.seal = sealOf(cases)
  for (const k of cases.filter((y) => y.base)) if (measure(x, k, resolve(cwd, k.base)).correct === 1) throw new Error(`case ${k.id}: its checks pass before any work, so they say nothing`)
  // A check that lets a known wrong result through would call the worse side as good.
  for (const k of cases) for (const dir of k.wrong) if (measure(x, k, resolve(cwd, dir)).correct === 1) throw new Error(`case ${k.id}: its checks accept ${dir}, which is wrong. Repair the checks first`)
  x.baseline = t.baseline
  x.jobs = jobsOf(x, ['with', 'without'])
  keep(x, cwd)
  return x
}
/** A new version with its reason. What was tried and did not help is not tried again without a difference. */
function propose(x, t, hypothesis, cwd, c, different) {
  const gone = x.protected.filter((p) => !t.candidate.includes(p))
  if (gone.length) throw new Error(`protected, and missing in the new words: ${gone.join(' | ')}`)
  const loose = x.subject.evolve ? [] : loosens(t.candidate.split('\n').filter((l) => !t.baseline.includes(l.trim()) || !l.trim()).join('\n'), c)
  if (loose.length) throw new Error(loose.join('\n'))
  const before = [...x.versions.map((v) => v.hypothesis), ...readLog('experiments', cwd).filter((e) => e.name === x.subject.name && e.verdict !== 'improved').flatMap((e) => e.hypotheses)]
  const same = before.find((h) => alike(h, hypothesis))
  if (same && !text(different)) throw new Error(`tried before without success: "${same}". Another idea, or "different": what is different now`)
  x.versions.push({ hypothesis: short(hypothesis, 300), candidate: t.candidate, ...(t.version ? { of: t.version } : {}), at: new Date().toISOString() })
}
/** Runs the fixed checks in the folder of a worker. */
function measure(x, k, dir) {
  const failed = []
  for (const check of k.checks) {
    const r = runCheck(check, { cwd: dir, minutes: 5 })
    if (r.refused) throw new Error(`${check}: ${r.output}`)
    if (!r.ok) failed.push(`${short(check, 80)}: ${short(r.output.trim().split('\n').slice(-3).join(' '), 200)}`)
  }
  return { correct: 1 - failed.length / k.checks.length, accepted: failed.length ? 0 : 1, failed }
}
/** Changed lines since the work began, committed or not; undefined where git does not know the folder. */
const changed = (dir, since) => {
  if (!git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: dir, allowFail: true }).trim()) return undefined
  // The state it began with: the last commit before the experiment, or the first one of a folder made for it.
  const from = git(['rev-list', '-1', `--before=${new Date(Date.parse(since) - 1000).toISOString()}`, 'HEAD'], { cwd: dir, allowFail: true }).trim() || git(['rev-list', '--max-parents=0', 'HEAD'], { cwd: dir, allowFail: true }).trim().split('\n').at(-1)
  const rows = git(['diff', '--numstat', from], { cwd: dir, allowFail: true }).split('\n').filter(Boolean)
  const added = git(['ls-files', '-o', '--exclude-standard', '-z'], { cwd: dir, allowFail: true }).split('\0').filter(Boolean)
  return rows.reduce((n, l) => { const [a, b] = l.split('\t'); return n + (Number(a) || 0) + (Number(b) || 0) }, 0) + added.reduce((n, f) => n + readFileSync(join(dir, f), 'utf8').split('\n').length - 1, 0)
}
const wordsFor = (x, job) => (job.side === 'with' ? x.versions[job.round - 1].candidate : x.baseline)

const average = (list) => Object.fromEntries(Object.keys(list[0]).filter((k) => list.every((r) => Number.isFinite(r[k]))).map((k) => [k, list.reduce((n, r) => n + r[k], 0) / list.length]))
/** Both sides of every task that is finished on both, for this round. One task is one witness, however often it was repeated. */
function pairs(x) {
  const of = (side, k, i) => x.jobs.filter((j) => j.side === side && j.case === k.id && j.repeat === i && j.result && (side === 'without' || j.round === x.round)).at(-1)
  return x.cases.flatMap((k) => { const both = Array.from({ length: x.repeats }, (_, i) => [of('with', k, i), of('without', k, i)]).filter(([a, b]) => a && b); return both.length ? [{ held: k.held, whole: both.length === x.repeats, with: average(both.map(([a]) => numbers(x, a))), without: average(both.map(([, b]) => numbers(x, b))) }] : [] })
}
const numbers = (x, j) => ({ ...j.result, context: wordsFor(x, j).length, ...(j.judged ? { quality: j.judged.quality, ...j.judged.ratings } : {}) })
export function judge(x, c = config()) {
  const all = pairs(x)
  const o = { paired: true, priorities: x.priorities, maxChance: x.fixed?.maxChance ?? c.experiments.maxChance, minPairs: x.fixed?.minPairs ?? c.experiments.minPairs }
  const r = weigh(all.map((p) => p.with), all.map((p) => p.without), o)
  // Whoever leaves results out chooses which tasks count.
  const missing = x.cases.length - all.filter((p) => p.whole).length
  if (missing && r.verdict !== 'worse') return { ...r, verdict: 'inconclusive', why: `${missing} of ${x.cases.length} tasks have no complete result, and what was left out could say the opposite` }
  // Better only where somebody could have looked at the answers is not better.
  const held = all.filter((p) => p.held)
  if (r.verdict === 'improved' && held.length) {
    const sum = (side, list = held) => list.reduce((n, p) => n + p[side].correct, 0)
    const seen = all.filter((p) => !p.held)
    if (sum('with') < sum('without') || (sum('with') === sum('without') && sum('with', seen) > sum('without', seen) && sum('without') < held.length)) return { ...r, verdict: 'inconclusive', why: `${r.why}, but not in the ${held.length} held task(s)` }
  }
  return r
}
/** What to do next, and why to stop. */
export function advice(x, c = config()) {
  const left = x.jobs.filter((j) => !j.result).length
  const late = minutes(x) >= x.minutes
  if (left && !late) return { stop: false, what: `${left} job(s) are open` }
  const r = judge(x, c)
  const why = late && left ? `the ${x.minutes} minutes are used` : null
  if (r.verdict === 'improved') return { stop: true, what: 'KEEP it', why }
  const more = x.round < x.rounds && !late
  if (r.verdict === 'worse') return more ? { stop: false, what: 'REFINE it: one change that answers the findings, or decide to leave it' } : { stop: true, what: 'REJECT it', why }
  if (r.verdict === 'equivalent') return more ? { stop: false, what: 'REFINE or REJECT it: what brings nothing is not kept' } : { stop: true, what: 'REJECT it: what brings nothing is not kept', why }
  return { stop: !more, what: more ? 'REFINE it, or end it without an answer' : 'no answer: neither kept nor rejected. More tasks could settle it, more rounds of these cannot', why }
}
/** For whoever improves it: what went wrong with it, from the tasks that are not held back. */
export function feedback(x) {
  const mine = x.jobs.filter((j) => j.side === 'with' && j.round === x.round && j.result)
  const shown = mine.filter((j) => !x.cases.find((k) => k.id === j.case).held)
  const found = shown.flatMap((j) => (j.judged?.findings ?? []).map((f) => ({ ...f, case: j.case })))
  return [...shown.flatMap((j) => j.result.failed.map((f) => `task ${j.case}, a check failed: ${f}`)),
    ...ASPECTS.flatMap((a) => found.filter((f) => f.aspect === a).map((f) => `task ${f.case}, ${f.serious ? 'serious, ' : ''}${a}, ${f.at}: ${f.what}${f.change ? ` -> ${f.change}` : ''}`)),
    ...(mine.length > shown.length ? [`held tasks: ${mine.filter((j) => !shown.includes(j) && j.result.accepted).length} of ${mine.length - shown.length} accepted`] : [])]
}
function show(x, c) {
  const n = advice(x, c)
  const r = judge(x, c)
  return [`experiment ${x.id}: ${x.objective}`, `${x.subject.kind} ${x.subject.name}, round ${x.round} of ${x.rounds}, ${Math.round(minutes(x))} of ${x.minutes} minutes, ${x.jobs.filter((j) => j.result).length} of ${x.jobs.length} jobs done`,
    ...x.versions.map((v, i) => `hypothesis ${i + 1} (${x.lens}): ${v.hypothesis}`),
    r.pairs ? `${r.verdict.toUpperCase()}: ${r.why}\n${table(r)}` : '', x.jobs.some((j) => j.side === 'with' && j.round === x.round && !j.result) ? '' : feedback(x).map((f) => `- ${f}`).join('\n'), `${n.stop ? 'STOP' : 'NEXT'}: ${n.what}${n.why ? ` (${n.why})` : ''}`].filter(Boolean).join('\n')
}

/**
 * Which way of working went well for which kind of task, from the finished tasks of all runs. Those were chosen
 * for it and differ in difficulty, so this names what is worth an experiment and proves nothing.
 */
export function methods(attempts = readLog('attempts'), c = config()) {
  const done = [...new Map(attempts.map((a) => [a.id, a])).values()].filter((a) => ['done', 'blocked'].includes(a.state))
  const out = []
  for (const kind of new Set(done.map((a) => a.kind))) {
    const mine = done.filter((a) => a.kind === kind)
    const ways = new Set(mine.flatMap((a) => [...(a.skills ?? []).map((s) => `skill ${s}`), ...(a.level ? [`thinking ${a.level}`] : []), ...(a.lessons?.length ? ['with lessons'] : []), ...(a.team?.handed ? ['together with agents'] : [])]))
    const has = (a, w) => a.skills?.includes(w.slice(6)) || `thinking ${a.level}` === w || (w === 'with lessons' && !!a.lessons?.length) || (w === 'together with agents' && !!a.team?.handed)
    for (const way of ways) {
      const [a, b] = [mine.filter((y) => has(y, way)), mine.filter((y) => !has(y, way))]
      const r = weigh(a.map(tested), b.map(tested), { priorities: c.experiments.priorities, maxChance: c.experiments.maxChance, minPairs: c.experiments.minPairs })
      out.push({ kind, way, tasks: a.length, others: b.length, accepted: a.filter((y) => y.state === 'done').length, first: a.filter((y) => y.state === 'done' && y.tries?.length === 1).length, compared: b.length ? r.verdict : 'inconclusive', why: r.why })
    }
  }
  return out.sort((a, b) => b.tasks - a.tasks)
}

const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch (e) { throw new Error(`${path}: ${e.message}`) } }
export function main(argv, cwd = ROOT, c = config()) {
  const [command] = argv
  const o = options(argv.slice(1), { flags: ['json'] })
  if (command === 'form') {
    if (!o.for) return FORM
    const e = JSON.parse(evolve(['export', o.for], cwd, c))
    return `${e.name}, version ${e.candidateVersion}: ${e.expects}\nIt was written from ${e.evidence.join(', ')}; a task made of these shows only that it knows them.\n"subject": {"evolve": "${o.for}"}\n\n${FORM}`
  }
  if (command === 'methods') { const all = methods(readLog('attempts', cwd), c); return o.json ? JSON.stringify({ version: 1, methods: all }, null, 1) : all.map((m) => `${m.kind}, ${m.way}: ${m.first} of ${m.tasks} at the first try, ${m.accepted} accepted; against ${m.others} others: ${m.compared}`).join('\n') || 'no finished tasks are recorded yet' }
  if (command === 'plan') { const x = plan(json(o._[0]), cwd, c); return `${show(x, c)}\nFixed now: tasks, checks, priorities, limits. Give each job to its own worker, in its own folder, with the words of "task <n>" and nothing about the comparison.${loosely(x.cases).length ? ` A worker can change what lies in their own folder: ${loosely(x.cases).join(', ')}. Better a copy elsewhere, by its whole path.` : ''}${x.cases.some((k) => !k.base && !k.wrong?.length) ? ` Nobody saw these checks fail yet: case ${x.cases.filter((k) => !k.base && !k.wrong?.length).map((k) => k.id).join(', ')}. "base" or "wrong" in the plan shows that they can.` : ''}` }
  const x = open(cwd)
  if (!x) { const last = readLog('experiments', cwd).slice(-5); if (!command || command === 'show') return last.length ? `no experiment is open. Last:\n${last.map((e) => `${e.at.slice(0, 10)} ${e.name}: ${e.verdict}, ${e.decision}. ${e.why}`).join('\n')}` : 'no experiment is open, and none was done'; throw new Error('no experiment is open') }
  const job = () => { const j = x.jobs[Number(o._[0]) - 1]; if (!j) throw new Error(`jobs are 1 to ${x.jobs.length}`); return j }
  const caseOf = (j) => x.cases.find((k) => k.id === j.case)
  if (!command || command === 'show') return show(x, c)
  if (command === 'jobs') {
    const all = x.jobs.map((j, i) => ({ job: i + 1, case: j.case, done: !!j.result, judged: !!j.judged }))
    // For whoever spreads work over agents: every open job can run beside every other one, in a folder of its own.
    if (o.json) return JSON.stringify({ version: 1, experiment: x.id, independent: true, ownFolder: true, minutesLeft: Math.max(0, Math.round(x.minutes - minutes(x))), jobs: all.filter((j) => !j.done).map((j) => ({ ...j, command: `node .ai-kit/experiment.mjs task ${j.job}`, finish: `node .ai-kit/experiment.mjs enter ${j.job} --dir <folder>` })) }, null, 1)
    return all.map((j) => `${j.job}  task ${j.case}  ${j.done ? `done${j.judged ? ', judged' : ''}` : 'open'}`).join('\n')
  }
  if (command === 'task') { const j = job(); const words = wordsFor(x, j); return `${caseOf(j).task}${words.trim() ? `\n\nHow to work on this:\n\n${words.trim()}` : ''}` }
  if (command === 'enter') {
    const j = job()
    if (j.result) throw new Error('this job has its result. A second one would be a choice between them')
    if (minutes(x) >= x.minutes) throw new Error(`the ${x.minutes} minutes are used: decide`)
    const broken = Object.entries(x.seal).filter(([f, h]) => !existsSync(f) || hash(readFileSync(f)) !== h)
    if (broken.length) throw new Error(`the measure was changed after the plan: ${broken.map(([f]) => f).join(', ')}. Restore it, or decide to end this experiment`)
    if (!o.dir || !existsSync(resolve(cwd, o.dir))) throw new Error('--dir: the folder in which this job was done')
    const dir = resolve(cwd, o.dir)
    if (x.jobs.some((y) => y !== j && y.dir === dir)) throw new Error('another job was done in this folder')
    const said = Object.fromEntries(['minutes', 'tokens', 'tries', 'corrections', 'asked', ...BESIDE].flatMap((k) => { if (o[k] === undefined) return []; const v = Number(o[k]); if (!(v >= 0)) throw new Error(`--${k} is a number`); return [[k, v]] }))
    const beside = BESIDE.filter((k) => said[k] !== undefined)
    if (['workflow', 'agent'].includes(x.subject.kind)) {
      const missing = ['minutes', 'tokens', ...BESIDE].filter((k) => said[k] === undefined)
      if (missing.length) throw new Error(`who does the work is compared, so every cost belongs to it, on both sides: --${missing.join(', --')}. Minutes; tokens of everybody, the coordinator too. 0 only where there was none`)
    }
    if (beside.length && said.minutes === undefined) throw new Error('--minutes: the work itself, without what is named beside it')
    // One number to compare, and its parts to see where it came from.
    if (beside.length) Object.assign(said, { work: said.minutes, minutes: Math.round((said.minutes + beside.reduce((n, k) => n + said[k], 0)) * 100) / 100 })
    const lines = changed(dir, x.started)
    Object.assign(j, { dir, result: { ...measure(x, caseOf(j), dir), ...(lines === undefined ? {} : { lines }), ...said }, at: new Date().toISOString() })
    keep(x, cwd)
    return `job ${o._[0]}: ${j.result.accepted ? 'all checks pass' : `${j.result.failed.length} of ${caseOf(j).checks.length} checks fail`}. ${advice(x, c).what}`
  }
  if (command === 'review') {
    const j = job()
    if (!j.result) throw new Error('nothing to judge yet')
    // Without its side: whoever knows which one is the new way finds what they expect.
    if (!o._[1]) return `Judge this result. You did not write it. Task:\n${caseOf(j).task}\n\nThe result is in ${j.dir}. Say what is wrong, with its place; nothing wrong is a possible answer.\n${REVIEW}`
    j.judged = judgement(json(o._[1]))
    keep(x, cwd)
    return `judged: ${j.judged.findings.length} finding(s)`
  }
  if (command === 'refine') {
    const n = advice(x, c)
    if (n.stop || x.jobs.some((j) => !j.result)) throw new Error(n.stop ? `no further round: ${n.what}` : n.what)
    const d = json(o._[0])
    if (!text(d.hypothesis)) throw new Error('"hypothesis": what the last round showed, and what this change does about it')
    for (const k of Object.keys(d)) if (!['hypothesis', 'candidate', 'different', 'lens'].includes(k)) throw new Error(`"${k}" was fixed with the plan`)
    const t = x.subject.evolve ? textsOf(x.subject, cwd) : { baseline: x.baseline, candidate: d.candidate }
    if (!text(t.candidate) || x.versions.some((v) => v.candidate === t.candidate)) throw new Error(x.subject.evolve ? `write the new version first: evolve.mjs refine ${x.subject.evolve} <file>` : '"candidate": the new words')
    const jobs = x.cases.length * x.repeats
    if (x.jobs.length + jobs > c.experiments.maxRuns) throw new Error(`experiments.maxRuns allows ${c.experiments.maxRuns} jobs`)
    if (d.lens) { if (!LENSES.includes(d.lens)) throw new Error(`"lens" is one of: ${LENSES.join(', ')}`); x.lens = d.lens }
    propose(x, t, d.hypothesis, cwd, c, d.different)
    x.round++
    x.jobs = [...x.jobs, ...jobsOf(x, ['with'])]
    keep(x, cwd)
    return show(x, c)
  }
  if (command === 'decide') {
    const n = advice(x, c)
    const left = x.jobs.filter((j) => !j.result).length
    if (left && !text(o.why)) throw new Error(`${left} job(s) are open. To end it all the same: --why`)
    const r = left && minutes(x) < x.minutes ? { ...judge(x, c), verdict: 'inconclusive', why: `ended before all jobs were done: ${short(o.why)}` } : judge(x, c)
    const decision = r.verdict === 'improved' ? 'keep' : ['worse', 'equivalent'].includes(r.verdict) ? 'reject' : 'open'
    const entry = { id: x.id, objective: x.objective, kind: x.subject.kind, name: x.subject.name, ...(x.subject.evolve ? { evolve: x.subject.evolve } : {}), lens: x.lens, hypotheses: x.versions.map((v) => v.hypothesis), baselineVersion: x.baseline ? hash(x.baseline) : 'none', candidateVersion: x.versions.at(-1).of ?? hash(x.versions.at(-1).candidate), conditions: { tasks: x.cases.length, held: x.cases.filter((k) => k.held).length, repeats: x.repeats, rounds: x.round, minutes: Math.round(minutes(x)), priorities: x.priorities }, verdict: r.verdict, why: r.why, pairs: r.pairs, metrics: r.metrics, failures: feedback(x).map((f) => short(f, 240)).slice(0, 8), decision, ...(text(o.why) ? { said: short(o.why) } : {}) }
    log('experiments', entry, cwd)
    save('experiment', null, cwd)
    const passed = x.subject.evolve ? evolve(['tested', x.subject.evolve, x.id], cwd, c) : ''
    return [`${r.verdict.toUpperCase()}: ${r.why}`, table(r), `decision: ${{ keep: 'keep', reject: 'leave it', open: `none. ${n.what}` }[decision]}`, passed, decision === 'keep' && !x.subject.evolve ? 'Nothing was changed. Bring it into use through evolve.mjs note and draft, or as an ordinary change that is reviewed.' : ''].filter(Boolean).join('\n')
  }
  throw new Error('commands: form, plan, jobs, task, enter, review, show, refine, decide, methods')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
