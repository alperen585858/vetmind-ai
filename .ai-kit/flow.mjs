#!/usr/bin/env node
// One way through the other scripts, for any piece of work. "begin" looks up what is known, says how much thinking it
// deserves and which of the scripts it needs, and which not. "done" asks whether all of them came to an end, and hands
// the outcome to the same records that a run of autopilot.mjs writes, so that everyday work teaches as much as a run.
// It judges no quality and permits nothing: that stays with verify.mjs, the auditor, the guard hook and the owner.
//   node .ai-kit/flow.mjs                     where everything on this branch stands, and the one next step
//   node .ai-kit/flow.mjs begin "<the task>" | <entry id> [--kind bug] [--files a,b] [--effort 1-5] [--impact 1-5] [--risk low|medium|high]
//                                             [--for 1.2]   the task of roadmap.mjs that this is
//                                             [--sure 1-99] how sure you are that the first approach works; it is held against what happens
//   node .ai-kit/flow.mjs draft               the beginning of a plan for it, for plan.mjs set
//   node .ai-kit/flow.mjs failed --did "<approach>" --why "<what was printed>" [--type limit|dependency|size|gate|criterion|checks]
//   node .ai-kit/flow.mjs done --did "<approach>" [--skills a,b] [--helped id] [--misled id]
//   node .ai-kit/flow.mjs drop --why "..."    it is not done; the reason is kept
import { known as knownWeak, soberly } from './abilities.mjs'
import { backlog, isLarge } from './backlog.mjs'
import { KIND_NAMES, choose, decide, factsOf, methodOf, prompt, specification, survey } from './discover.mjs'
import { evidence, kept, openIn, probeText } from './evaluate.mjs'
import { STRATEGY, absorb, recall, recallText } from './experience.mjs'
import { SOURCE } from './hygiene.mjs'
import { reading, readingText } from './context.mjs'
import { news } from './debt.mjs'
import { redact } from './integrity.mjs'
import { unlooked } from './interface.mjs'
import { ROOT, classify, config, git, isMain, isTest, readState, snapshot, untracked } from './lib.mjs'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { lookBack, lookBackText } from './improve.mjs'
import { lacking } from './judgement.mjs'
import { tend, tuned } from './evolve.mjs'
import { lessons, line, relevant, used } from './memory.mjs'
import { assess, chosenOf, decisionOf, doubts, failed as rethink, instructions, open as deliberate, putAside, unsettled } from './reason.mjs'
import { barredTask, beginLine, headline, roadmap, states } from './roadmap.mjs'
import { skillLines } from './skills.mjs'
import { expected } from './time.mjs'
import { FACE, cli, currentBranch, load, log, options, readLog, save, shortId, slug } from './state.mjs'
import { conflict, facts as teamFacts, outOf, summary } from './team.mjs'

const workOf = (cwd) => `work/${slug(currentBranch(cwd))}`
const bare = (files) => (files ?? []).map((f) => f.replace(/^new:/, ''))
const loopAt = (l) => l?.rounds[0]?.at ?? ''

/** What is being worked on here: the open task of a run, or what "begin" noted. */
export function current(cwd = ROOT) {
  const run = load('autopilot', null, cwd)
  const task = run?.branch === currentBranch(cwd) && run.tasks.find((t) => t.id === run.open)
  return task ? { ...task, run: true } : load(workOf(cwd), null, cwd)
}
/** Which scripts this task needs, with the command. Most need none of them, and then nothing is said. */
export function route(f, level) {
  const parts = groups(bare(f.files)).length
  const code = bare(f.files).some((p) => SOURCE.test(p) && !isTest(p))
  const quoted = f.title.replace(/["`$\\]/g, '').slice(0, 80)
  const face = shows(f.kind) && bare(f.files).some((p) => FACE.test(p) && !isTest(p))
  return [
    face ? 'People see this: before the first change look at it running: `node .ai-kit/interface.mjs look <address> --view <name>`. It is not done before somebody looked at it afterwards.' : '',
    methodOf(f.kind) === 'measure' ? `Measured: before the first change \`node .ai-kit/loop.mjs start "${quoted}" --score "<command that prints a number>" --better lower${f.files.length ? ` --scope "${bare(f.files).join(',')}"` : ''}\`; "end" it when it says STOP. Without a gain nothing is kept.` : '',
    f.effort >= 4 || (level !== 'direct' && f.effort === 3 && parts > 1) ? 'In steps: once the way is decided, `node .ai-kit/flow.mjs draft` prints the beginning of a plan. `plan.mjs set` then says whether agents are worth it, by time and tokens.' : '',
    code && ['medium', 'high'].includes(f.risk) ? 'A mistake here is expensive, so see whether the checks would notice one, before the end: `node .ai-kit/evaluate.mjs probe`.' : '',
  ].filter(Boolean)
}
/** Work whose result somebody looks at, when it is about files that decide what they see. */
const shows = (kind) => kind === 'task' || ['show', 'add'].includes(methodOf(kind))
/** Files git does not know yet, that came here since the work began; copied and unpacked ones keep an old time of their own. */
const born = (w, cwd) => untracked(cwd).filter((p) => (lstatSync(join(cwd, p), { throwIfNoEntry: false })?.ctimeMs ?? 0) >= Date.parse(w.started ?? 0))
/** Folders stand for parts of the product; a test belongs to what it tests. Only a first guess for "does it have parts". */
const groups = (files) => [...new Set(files.filter((p) => !isTest(p)).map((p) => p.split('/').slice(0, -1).join('/')))]

/** Everything begun for this work that did not come to an end. Asked before it counts as done, by a run too. */
export function unfinished(w, cwd = ROOT) {
  const out = []
  const branch = slug(currentBranch(cwd))
  const plan = load(`plans/${branch}`, null, cwd)
  const loop = load(`loops/${branch}`, null, cwd)
  if (outOf(plan).length) out.push(`agents still work on step ${outOf(plan).join(', ')}: node .ai-kit/team.mjs collect, or cancel what is not needed`)
  else if (plan?.started > w.started) out.push(`the plan made for this is not finished (${plan.steps.filter((s) => s.finished).length} of ${plan.steps.length} steps): node .ai-kit/plan.mjs ${plan.steps.every((s) => s.finished) ? 'finish' : 'next'}, or "drop" it if another way was taken`)
  if (loopAt(loop) > w.started) out.push('the loop that measures this is open: node .ai-kit/loop.mjs show, then "end"')
  const thought = decisionOf(w.id, cwd)
  if (thought && thought.level !== 'direct' && !thought.settled) out.push(`the decision is open (thinking: ${thought.level}, because: ${thought.why.join('; ')}): node .ai-kit/reason.mjs show ${w.id}`)
  if (w.id && shows(w.kind)) out.push(...unlooked([...new Set([...git(['diff', '--name-only', '-z', w.from], { cwd, allowFail: true }).split('\0').filter(Boolean), ...born(w, cwd)])], cwd))
  if (thought?.settled && chosenOf(thought)?.kind === 'nothing') out.push(`it was decided to do nothing: "${w.run ? 'skip" the task' : 'drop" it'} with that reason, or decide again`)
  return out
}
/** What the plan and the loop of this work came to. They are closed by now, so it comes from their records. */
export function outcome(w, cwd = ROOT) {
  const branch = currentBranch(cwd)
  const mine = (name, since) => readLog(name, cwd).filter((x) => x.branch === branch && x.at > since).at(-1)
  // What was measured for an approach that failed is not the measure of the one that replaced it.
  const failed = w.attempts?.at(-1)?.failed ? null : w.attempts?.findLast((a) => a.failed && a.at)?.at
  const [plan, loop] = [mine('plans', w.started), mine('loops', failed ?? w.started)]
  const open = load(`plans/${slug(branch)}`, null, cwd)
  const team = open?.started > w.started ? summary(open) : plan?.team
  return {
    ...(team ? { team } : {}), ...(plan ? { plan: { steps: plan.steps, revisions: plan.revisions, retries: plan.retries } } : {}),
    ...(loop ? { measured: { goal: loop.goal, from: loop.from, to: loop.to, rounds: loop.rounds, gain: loop.from === null ? null : !!loop.helped } } : {}),
  }
}
/** The approach at hand was measured and brought nothing. What an earlier attempt measured says nothing about it. */
export function noGain(w, cwd = ROOT) {
  const { measured: m } = outcome({ ...w, started: w.attempts?.findLast((a) => a.failed && a.at)?.at ?? w.started }, cwd)
  return m?.gain === false ? `measured, and nothing was better than before (${m.goal}: ${m.from} -> ${m.to ?? '-'})` : null
}
/** The decision behind a task, short, for whoever learns from it later. */
export function thoughtOf(id, cwd = ROOT) {
  const item = decisionOf(id, cwd)
  // After a failure the decision is open again; what was thought then is what there is to learn from.
  const d = (item?.rounds.at(-1) ?? item?.earlier?.at(-1))?.draft
  return { level: item?.level, ...(d ? { choice: d.options.find((o) => o.name === d.choice).how, because: d.because, ...(d.sure ? { sure: d.sure } : {}), fears: d.fails, cause: d.cause, despite: item.settled?.despite, assumptions: d.assumptions.map(({ text, state, matters }) => ({ text, state, matters })) } : {}) }
}

/**
 * All that is open here, the innermost first: what has to end before the rest can go on. The first is the next step.
 * @returns {{text, next}[]}
 */
export function standing(cwd = ROOT, now = Date.now()) {
  const out = []
  const add = (text, next) => out.push({ text, next })
  const recent = (at) => now - Date.parse(at) < 3 * 86_400_000
  const branch = currentBranch(cwd)
  const run = load('autopilot', null, cwd)
  const inRun = run && (run.branch === branch || run.limits.mode === 'discovery')
  const w = current(cwd)
  const cases = load('cases', null, cwd)
  const question = cases?.cases[cases.current]
  if (question && !question.decision && recent(question.at)) add(`Open question: ${question.question}`, 'node .ai-kit/case.mjs show')
  const thought = unsettled(cwd)
  if (thought && (thought.key === w?.id || recent(thought.at))) add(`Open decision (${thought.level}): ${thought.question}`, `node .ai-kit/reason.mjs show ${thought.key}`)
  const loop = load(`loops/${slug(branch)}`, null, cwd)
  if (loop) add(`Improvement loop on this branch: ${loop.goal}, round ${loop.rounds.length - 1}`, 'node .ai-kit/loop.mjs show')
  const plan = load(`plans/${slug(branch)}`, null, cwd)
  if (plan) add(`Plan on this branch: ${plan.goal} - ${plan.steps.filter((s) => s.finished).length} of ${plan.steps.length} steps done${outOf(plan).length ? `, ${outOf(plan).length} with agents` : ''}`, outOf(plan).length || plan.team?.agents ? 'node .ai-kit/team.mjs next' : 'node .ai-kit/plan.mjs next')
  const trial = load('experiment', null, cwd)
  if (trial) add(`Experiment: ${trial.objective}, ${trial.jobs.filter((j) => j.result).length} of ${trial.jobs.length} jobs done`, 'node .ai-kit/experiment.mjs show')
  if (w && !w.run) add(`Work on this branch: ${w.title}${w.attempts.length ? `, ${w.attempts.length} approach(es) failed` : ''}`, 'node .ai-kit/flow.mjs done --did "..."')
  if (inRun) add(`A run of /improve is open here (${run.limits.mode}${run.goal ? `, goal: ${run.goal}` : ''}): ${run.tasks.filter((t) => t.state === 'done').length} tasks done${run.halted ? ', HALTED by the owner' : run.pauses?.length && !run.pauses.at(-1).to ? ', PAUSED by the owner' : run.open ? `, ${run.open} is open` : ''}. If this session works on it, nothing of it is lost and nothing has to be done twice`, `node .ai-kit/autopilot.mjs ${run.halted ? 'report' : 'status, then next'}`)
  const far = headline(cwd)
  if (far) add(far, 'node .ai-kit/roadmap.mjs')
  return out
}
export const standingText = (open) => [...open.map((x) => `${x.text}. ${x === open[0] ? 'Go on with' : 'After that'}: ${x.next}`)].join('\n')

/** What git knows about the work since it began: committed or not. */
function changes(w, cwd) {
  const commits = git(['rev-list', '--no-merges', '--reverse', `${w.from}..HEAD`], { cwd, allowFail: true }).split('\n').filter(Boolean)
  const rows = git(['diff', '--numstat', '--no-renames', '-z', w.from], { cwd, allowFail: true }).split('\0').filter(Boolean).map((l) => l.split('\t'))
  for (const p of born(w, cwd)) rows.push([statSync(join(cwd, p), { throwIfNoEntry: false })?.isFile() ? readFileSync(join(cwd, p), 'utf8').split('\n').length : 0, 0, p])
  return { commits, files: rows.map((r) => r[2]), lines: rows.filter(([, , f]) => !isTest(f)).reduce((n, [a, b]) => n + (Number(a) || 0) + (Number(b) || 0), 0) }
}
/** How many of the files that existed and were changed the reading list had named; files named by hand do not count. */
function listed(w, files) {
  const code = files.filter((f) => SOURCE.test(f) && !isTest(f) && !bare(w.files ?? []).includes(f))
  return { listed: w.reading.length, changed: code.length, hit: code.filter((f) => w.reading.includes(f)).length, missed: code.filter((f) => !w.reading.includes(f)).slice(0, 8) }
}
/** A plan to be filled in. Files that belong together are one step; whoever writes it knows better and may cut otherwise. */
function draft(w, cwd, c) {
  const f = teamFacts(cwd, c)
  const files = w.files ?? []
  const sets = []
  for (const file of files) {
    const near = sets.filter((s) => s.some((g) => conflict({ files: [g] }, { files: [file] }, f)))
    for (const s of near) sets.splice(sets.indexOf(s), 1)
    sets.push([...near.flat(), file])
  }
  const thought = decisionOf(w.id, cwd)
  const chosen = chosenOf(thought)
  const criteria = (w.criteria ?? []).map(({ text, check, manual }) => ({ text, ...(check ? { check } : manual ? { manual } : { check: '' }) }))
  return JSON.stringify({
    goal: w.title, urgency: 'normal', criteria: criteria.length ? criteria : [{ text: '', check: '' }],
    steps: (sets.length ? sets : [[]]).map((s, i) => ({ id: i + 1, do: '', files: s, check: '', effort: Math.max(1, (w.effort ?? 2) - (sets.length > 1 ? 1 : 0)), ...(chosen ? { needs: chosen.how } : {}) })),
    assumptions: doubts(thought).map((a) => a.text), notDoing: w.notDoing ?? [],
  }, null, 1)
}

function begin(o, cwd, c) {
  if (load('autopilot', null, cwd)) throw new Error('a run is open and chooses its tasks itself: node .ai-kit/autopilot.mjs next')
  const now = load(workOf(cwd), null, cwd)
  if (now) throw new Error(`open on this branch: ${now.title}. First "done" or "drop"`)
  const said = o._.join(' ').trim()
  if (!said) throw new Error('begin "<the task>", or the id of an entry of discover.mjs')
  const s = survey({ c })
  const entry = s.list.find((x) => x.id === said)
  if (!entry && /^[0-9a-f]{8}$/.test(said)) throw new Error(`no open entry ${said}`)
  for (const k of ['effort', 'impact']) if (o[k] !== undefined && !/^[1-5]$/.test(o[k])) throw new Error(`--${k} is 1 to 5`)
  if (o.sure !== undefined && !/^[1-9]\d?$/.test(o.sure)) throw new Error('--sure is 1 to 99, in per cent')
  if (o.risk !== undefined && !['low', 'medium', 'high'].includes(o.risk)) throw new Error('--risk is low, medium or high')
  if (o.kind !== undefined && !KIND_NAMES.includes(o.kind)) throw new Error(`--kind is one of ${KIND_NAMES.join(', ')}`)
  let goal = null
  if (o.for !== undefined) {
    const r = roadmap(cwd)
    goal = r && states(r, { attempts: readLog('attempts', cwd), ...backlog(cwd) }).get(o.for)
    if (!goal || goal.state !== 'open') throw new Error(`--for ${o.for}: ${goal ? `that task is ${goal.state}` : 'no such task'}. node .ai-kit/roadmap.mjs next`)
    if (goal.task.entry && goal.task.entry !== entry?.id) throw new Error(`that task is an entry of the backlog: ${beginLine(goal)}`)
    const barred = barredTask(r, goal, cwd)
    if (barred) throw new Error(`--for ${o.for}: ${barred}`)
    goal = { roadmap: o.for, objective: r.id }
  }
  let x = entry
  if (!x) {
    const files = (o.files ?? '').split(',').map((f) => f.trim()).filter(Boolean)
    // What the files say about the risk holds; words can only raise it.
    const seen = files.length ? classify(bare(files).map((path) => ({ path, status: 'M' })), 0, c).level : 'low'
    const order = ['none', 'low', 'medium', 'high']
    const title = redact(said).replace(/\s+/g, ' ').slice(0, 160)
    x = { id: shortId(`${title}\0${Date.now()}`), kind: o.kind ?? 'task', title, files, items: [], risk: order[Math.max(1, order.indexOf(seen), order.indexOf(o.risk ?? 'low'))], rated: { effort: Number(o.effort ?? 2), impact: Number(o.impact ?? 3) } }
  }
  const f = factsOf(x, s)
  const before = readLog('attempts', cwd)
  const thinking = assess(f, c)
  // How much is handed out may be on trial; everything else is as the owner set it.
  const lessonsFor = (k) => relevant(s.known, { files: x.files, text: x.title, kind: x.kind, c: k })
  const listFor = (k) => reading(`${x.title} ${entry?.idea?.problem ?? ''}`, { cwd, c: k, seeds: bare(x.files) })
  const { c: own, tried } = tuned({ id: x.id, kind: x.kind, title: x.title, files: x.files }, cwd, c, undefined, (name, a, b) => (name === 'memory.limit' ? lessonsFor(a).length !== lessonsFor(b).length : listFor(a).read.length !== listFor(b).read.length))
  const known = lessonsFor(own)
  const item = deliberate({ key: x.id, question: x.title, files: x.files, ...thinking }, cwd)
  const spec = entry ? specification(x, s) : null
  // For the words of the task and the files it names. A list that cannot be made stops nobody.
  let list = null
  try { list = listFor(own) } catch { /* no history, or nothing to read yet */ }
  save(workOf(cwd), { ...goal, id: x.id, title: x.title, ...(list?.read.length ? { reading: list.read.map((r) => r.path) } : {}), kind: x.kind, ...(tried ? { setting: tried } : {}), files: x.files, risk: x.risk, effort: f.effort, expected: expected(f.effort, before).minutes, ...(o.sure ? { sure: Number(o.sure) } : {}), entry: !!entry, ...(entry?.idea ? { idea: true, large: isLarge(entry), success: entry.idea.success } : {}), asks: !!spec?.needsOwner, criteria: spec?.acceptance, notDoing: entry?.idea?.notDoing, lessons: known.map((l) => l.id), attempts: [], from: git(['rev-parse', 'HEAD'], { cwd }).trim(), started: new Date().toISOString() }, cwd)
  used(known.map((l) => l.id), 'given', cwd)
  const past = f.failures ? readLog('attempts', cwd).filter((a) => a.files?.some((p) => x.files.includes(p))).flatMap((a) => (a.tries ?? []).filter((t) => t.failed)).slice(-3).map((t) => `Did not work here before: ${t.did} -> ${t.failed}`) : []
  return [
    ...(entry ? [prompt(x, { ...s, begun: true })] : [`${x.title} (${x.id}), ${x.risk} risk${x.files.length ? '' : '. No --files: what history and lessons say about places is missing'}`, ...known.map((l) => `lesson ${line(l, c)}`), ...past, ...skillLines(f, thinking.level)]),
    ...(list?.read.length ? [readingText(list)] : []),
    ...[knownWeak(x.kind, before), o.sure ? soberly(Number(o.sure), before) : ''].filter(Boolean),
    instructions(item, c), ...route(f, item.level),
    `At the end: node .ai-kit/flow.mjs done --did "<the approach in one sentence>"${known.length ? '; a lesson that helped or led you astray: --helped <id>, --misled <id>' : ''}. An approach that failed: node .ai-kit/flow.mjs failed`,
  ].join('\n')
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest)
  if (!command) {
    const open = standing(cwd)
    if (open.length) return standingText(open)
    const s = survey({ c })
    const next = choose(s.list, { count: 3 })
    return `nothing is open here.\n${next.length ? `Worth doing next:\n${next.map((x) => `- ${x.id} ${x.title}${x.state === 'accepted' ? ', accepted by the owner' : ` (${x.risk} risk)`}`).join('\n')}\nBegin one, or something else: node .ai-kit/flow.mjs begin <id> | "<the task>"` : 'The list is empty: node .ai-kit/discover.mjs look'}`
  }
  if (command === 'begin') return begin(o, cwd, c)
  const w = current(cwd)
  if (!['draft', 'failed', 'done', 'drop'].includes(command)) throw new Error('commands: (none), begin, draft, failed, done, drop')
  if (!w) throw new Error('nothing was begun on this branch')
  if (command === 'draft') return draft(w, cwd, c)
  if (w.run) throw new Error(`this is the task of a run: node .ai-kit/autopilot.mjs ${command === 'drop' ? 'skip' : 'done'} ${w.id}`)
  if (o.missing !== undefined) w.missing = lacking(o.missing)
  const say = (t) => redact(t).replace(/\s+/g, ' ').trim().slice(0, 300)
  const close = (state, why, more = {}) => {
    const { commits, files, lines } = changes(w, cwd)
    if (w.entry) decide(w.id, state === 'done' ? 'done' : 'dismissed', why, [w], 'run')
    const record = { by: 'session', ...(w.effort ? { effort: w.effort } : {}), ...(w.expected ? { expected: w.expected } : {}), ...(w.sure ? { sure: w.sure } : {}), ...(w.idea ? { idea: true, large: !!w.large } : {}), ...(w.missing ? { missing: w.missing } : {}), ...(w.roadmap ? { roadmap: w.roadmap, objective: w.objective } : {}), id: w.id, title: w.title, kind: w.kind, files: w.files.length ? w.files : files.slice(0, 12), state, why, tries: w.attempts, lines, minutes: Math.round((Date.now() - Date.parse(w.started)) / 60_000), commits, lessons: w.lessons, ...(w.reading && state === 'done' ? { reading: listed(w, files) } : {}), ...outcome(w, cwd), ...kept(cwd), ...more, ...thoughtOf(w.id, cwd) }
    const was = readLog('attempts', cwd)
    log('attempts', record, cwd)
    if (state !== 'done') putAside(w.id, cwd)
    save(workOf(cwd), null, cwd)
    // What was known when it was done, not what it has just taught. A fault in here must not cost the result.
    const known = lessons(cwd, c)
    const learned = absorb({ cwd, c }).filter((r) => r.did !== 'refused').map((r) => `learned: ${r.text}`)
    let changed = []
    try { changed = tend(cwd, c).map((t) => `way of working: ${t}`) } catch (error) { changed = [`the way of working was not looked at: ${error.message}`] }
    try { changed.push(...news(cwd, c)) } catch { /* another format of the session records: then nothing is known */ }
    let back = []
    try { back = lookBackText(lookBack({ at: new Date().toISOString(), ...record }, was, known)) } catch { /* a help, and the work is closed already */ }
    return [...back, ...learned, ...changed]
  }
  if (command === 'drop') {
    if (!o.why) throw new Error('--why: the next attempt learns from it')
    const left = unfinished({ ...w, id: '' }, cwd)
    if (left.length) return { text: `not yet:\n${left.map((x) => `- ${x}`).join('\n')}`, code: 1 }
    return [`dropped: ${w.title}. The code stays as it is`, ...close(w.attempts.length ? 'blocked' : 'rejected', say(o.why))].join('\n')
  }
  if (!o.did) throw new Error('--did: the approach in one sentence, so that the next one can learn from it')
  if (command === 'failed') {
    if (!o.why) throw new Error('--why: what was printed or seen')
    if (o.type !== undefined && !STRATEGY[o.type]) throw new Error(`--type is one of ${Object.keys(STRATEGY).join(', ')}`)
    const tried = { at: new Date().toISOString(), did: say(o.did), failed: say(o.why), type: o.type ?? 'other' }
    const before = recall({ id: w.id, files: w.files, kind: w.kind, ...tried }, readLog('attempts', cwd))
    const thought = rethink(w.id, { ...tried, before }, cwd)
    save(workOf(cwd), { ...w, attempts: [...w.attempts, tried] }, cwd)
    return [recallText(before), instructions(thought, c)].filter(Boolean).join('\n\n')
  }
  const names = (t) => (t ?? '').split(',').map((n) => n.trim()).filter(Boolean)
  for (const what of ['helped', 'misled']) { const strange = names(o[what]).filter((i) => !w.lessons.includes(i)); if (strange.length) throw new Error(`--${what}: this work was not given ${strange.join(', ')}`) }
  const todo = unfinished(w, cwd)
  const useless = noGain(w, cwd)
  if (useless) todo.push(`${useless}: take the change back and "drop" it, or measure another idea`)
  if (w.success && !o.useful) todo.push(`--useful: this was to be worth it when "${w.success}". What did you see of that? If it shows only later: --useful "later: when and where"`)
  const { id } = snapshot({ cwd })
  const checked = id ? readState(`verify-${id}`)?.result : 'nothing to check'
  if (!checked) todo.push('nothing was checked on this content: node .ai-kit/verify.mjs --quick')
  if (checked === 'failed') todo.push('the checks on this content failed: repair the cause, then node .ai-kit/verify.mjs')
  if (todo.length) return { text: `not done yet:\n${todo.map((x) => `- ${x}`).join('\n')}`, code: 1 }
  for (const what of ['helped', 'misled']) used(names(o[what]), what, cwd)
  w.attempts.push({ did: say(o.did) })
  const came = outcome(w, cwd)
  const { probe } = evidence(cwd)
  const open = openIn(w.criteria ?? [], w.kind)
  const agreed = !w.asks || backlog(cwd).decisions[w.id]?.state === 'accepted'
  const learned = close('done', undefined, { skills: names(o.skills), checked, ...(o.useful ? { useful: { seen: !/^\s*later\b/i.test(o.useful), text: say(o.useful) } } : {}) })
  return [`done: ${w.title}. Checks on this content: ${checked}${checked === 'quick' ? '; the full ones and the review come at the end of the batch, finish-batch' : checked === 'partial' ? '; no check covers all of it, node .ai-kit/verify.mjs says what. Report that as not checked' : ''}`, ...(agreed ? [] : ['THE OWNER HAS NOT AGREED TO THIS: say so in your report, and merge nothing of it before they do']), ...(probe?.missed.length ? [`Say so in your report: ${probeText(probe)}`] : []), ...(open.length ? [`The criteria leave open: ${open.join('; ')}`] : []), ...(came.measured ? [`measured: ${came.measured.from} -> ${came.measured.to}`] : []), ...learned].join('\n')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
