#!/usr/bin/env node
// Turns what came back in separate tasks into a better way of working: a skill, a shorter skill, another
// wording of a task. It reads the records that are there anyway and keeps only its candidates, in
// .git/ai-kit-learning, where no session loads them. A script can check the form of a candidate and count what
// became of the tasks that had it; whether it is good, only those tasks and the owner can say.
// candidate -> experimental -> evaluated -> active -> deprecated, or rejected. The owner is asked before a trial,
// an activation and a rollback, and a run does none of them. One exception: a value or a lesson that they allowed
// beforehand (evolution.allow) is tried, kept and taken back by the numbers alone.
//   node .ai-kit/evolve.mjs                        what is worth improving, and where each candidate stands
//   node .ai-kit/evolve.mjs review [<skill>]       the installed skills and agents: what a script can see in them
//   node .ai-kit/evolve.mjs ways                   the way of working as a whole: getting better or not, what each advice did, what nobody uses
//   node .ai-kit/evolve.mjs backlog                every weakness and change with evidence, cause, expectation, result, risk and way back
//   node .ai-kit/evolve.mjs engine                 whether improving the way of working has paid so far, and when it stops
//   node .ai-kit/evolve.mjs history                every change of it, and what became of the tasks since
//   node .ai-kit/evolve.mjs note "<what comes back>" --kind "new skill" --from <commit|task|lesson>,... [--target <skill>]
//   node .ai-kit/evolve.mjs form <opportunity>     all that is known about it, and what to write
//   node .ai-kit/evolve.mjs draft <opportunity> <file> | refine <id> <file> --why "..." | check <id> | show <id> [--text]
//   node .ai-kit/evolve.mjs trial <id> | activate <id> [--why "..."] | rollback <id> --why "..." | reject <id> --why "..."
//   node .ai-kit/evolve.mjs export <id> | result <id> <file>    for a program that compares versions
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { median, weigh } from './compare.mjs'
import { METHOD, methodOf } from './discover.mjs'
import { STRATEGY, absorb, patterns, skillCandidates } from './experience.mjs'
import { sessions } from './efficiency.mjs'
import { commandsIn, judgeCommand } from './hooks/guard.mjs'
import { endedOf, agreed, allowed, holds, lostIn, outcomes, permitted, resting, settingOf, verdictOn, weaknesses, withSetting } from './improve.mjs'
import { judged } from './judgement.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { barredCommand } from './limits.mjs'
import { gather, proposals } from './learn.mjs'
import { forbidden, lessons, replace, wordsOf } from './memory.mjs'
import { alike } from './reason.mjs'
import { applies, clashes, installed, read, sentences } from './skills.mjs'
import { cli, load, locked, options, ownersYes, readLog, save, shortId, today } from './state.mjs'

export const KINDS = ['new skill', 'improve skill', 'combine skills', 'simplify skill', 'remove repetition', 'improve agent', 'improve prompt', 'replace strategy', 'simplify workflow', 'add check']
/** Found and moved by the records alone; nobody writes a text for them. */
const COUNTED = ['tune setting', 'drop lesson']
const WORDING = ['improve prompt', 'replace strategy']
const FILE = ['new skill', 'improve skill', 'combine skills', 'simplify skill', 'remove repetition', 'improve agent']
const LESS = ['simplify skill', 'remove repetition']
/** From where to where. Nothing becomes active that was not tried, and nothing tried that does not hold up in form. */
const NEXT = { candidate: ['experimental', 'evaluated', 'rejected'], experimental: ['evaluated', 'candidate', 'rejected'], evaluated: ['active', 'candidate', 'rejected'], active: ['deprecated'], deprecated: [], rejected: [] }
/** These hold the limits and the judgement of the work. What improves them is the owner's to write. */
const PROTECTED = new Set(['finish-batch', 'improve', 'evolve-skills', 'engineering-auditor', 'auditor'])
const SAFETY = /\b(verify|verif\w+|audit\w*|owner|push|merge|publish|deploy|secrets?|permission|tests?|guard|irreversible|never|do not|don't|not change|ask|approv\w+|confirm\w*|review\w*|checks?|delete\w*|stop|at most|limits?|private)\b/i
const FIELDS = ['name', 'description', 'argument-hint']

const short = (t, n = 110) => { const s = (t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const text = (v) => typeof v === 'string' && v.trim().length > 0
const list = (v) => (Array.isArray(v) ? v.filter(text) : [])
const store = (cwd) => {
  const s = { items: {}, noted: [], found: {}, sizes: [], habits: null, ...load('evolution', {}, cwd) }
  for (const x of Object.values(s.items)) { x.trials ??= []; x.history ??= []; x.versions ??= [] }
  return s
}
const closed = (name) => PROTECTED.has((name ?? '').toLowerCase())
/** Only a name exactly as it is installed: "./x", "x/" or other letters lead to the same file. */
const knows = (kind, target, root) => (WORDING.includes(kind) ? !!original(target) : installed(root, kind === 'improve agent' ? 'agents' : 'skills').some((s) => s.name === target))
const pathOf = (x) => (x.kind === 'improve agent' ? `.claude/agents/${x.target}.md` : `.claude/skills/${x.target ?? x.name}/SKILL.md`)
const current = (path, root) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null)
/** A link leads somewhere nobody was asked about. */
const noLinks = (path, root) => { const parts = path.split('/'); parts.forEach((_, i) => { const p = parts.slice(0, i + 1).join('/'); if (lstatSync(join(root, p), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${p} is a link; change what it leads to by hand`) }) }
const original = (target) => { const [what, key] = (target ?? '').split(':'); return what === 'method' ? METHOD[key] : what === 'strategy' ? STRATEGY[key] : undefined }

/* ---------- The skills that are there ---------- */

const USE_WHEN = /\b(use (it )?(when|before|for|after|while)|when |used by|required)/i
/** What a script can see in one skill or agent: [{kind, what}]. Nothing here says that the skill works badly. */
export function review(s, all, root = ROOT, c = config()) {
  const out = []
  const add = (kind, what) => out.push({ kind, what })
  const { body } = read(s.text)
  if (s.text.length > c.evolution.maxChars * 1.25) add('simplify skill', `${s.text.length} characters; more than ${c.evolution.maxChars} is read in full each time it is opened`)
  if (!s.description) add('improve skill', 'no description, so nothing says when to open it')
  else if (!s.manual) {
    if (!USE_WHEN.test(s.description)) add('improve skill', 'the description does not say when to use it')
    if (!s.agent && !/\bnot (for|when|to)\b|\bexcept\b/i.test(s.description)) add('improve skill', 'the description does not say when it is the wrong one')
    if (s.description.length > 700) add('simplify skill', `a description of ${s.description.length} characters, which every session loads`)
  }
  for (const [a, b] of clashes(s.text, s.text)) if (a < b) add('improve skill', `says both "${short(a, 80)}" and "${short(b, 80)}"`)
  const own = sentences(s.text)
  for (const line of new Set(own.filter((x, i) => own.indexOf(x) !== i))) add('remove repetition', `says twice: "${short(line, 80)}"`)
  for (const other of all.filter((o) => o.name !== s.name)) {
    const same = clashes(s.text, other.text, 'same')
    if (same.length >= 3) add('remove repetition', `${same.length} sentences are also in ${other.name}, such as "${short(same[0][0], 80)}"`)
    for (const [a, b] of clashes(s.text, other.text)) if (s.name < other.name) add('improve skill', `"${short(a, 70)}" against ${other.name}: "${short(b, 70)}"`)
  }
  for (const script of new Set(body.match(/\.ai-kit\/[\w-]+\.mjs/g) ?? [])) if (!existsSync(join(root, script))) add('improve skill', `names ${script}, which does not exist`)
  const asks = sentences(s.text).filter((x) => /\bask (the (owner|user)|for (permission|approval|confirmation))\b/i.test(x) && !/\b(do not|never|without|once)\b/i.test(x))
  if (asks.length >= 3) add('simplify skill', `asks for approval in ${asks.length} places; one question that holds them all is enough`)
  const live = (s.text.match(/^!`/gm) ?? []).length
  if (live > 2) add('simplify skill', `${live} commands run each time it is opened`)
  return out
}
/** What became of the tasks in which a skill was used. Those were chosen for it, so this compares nothing. */
export function usage(name, attempts) {
  const mine = attempts.filter((a) => a.skills?.includes(name) && ['done', 'blocked'].includes(a.state))
  return { tasks: mine.length, first: mine.filter((a) => a.state === 'done' && a.tries?.length === 1).length, blocked: mine.filter((a) => a.state === 'blocked').length }
}

/* ---------- What is worth improving ---------- */

/** Tasks before "nobody uses it" means something. */
const IDLE = 20
/** Words that any description has. Sharing them says nothing. */
const PLAIN = new Set('another one two more than something somebody already work works change changes how what which where only same other time later found needs new used using task tasks decides'.split(' '))
/** Installed skills that speak of the same things, nearest first. */
export function near(said, root = ROOT) {
  const about = wordsOf(said)
  return installed(root).map((s) => ({ name: s.name, common: [...wordsOf(`${s.name} ${s.description}`)].filter((w) => about.has(w) && !PLAIN.has(w)) })).filter((s) => s.common.length >= 3).sort((a, b) => b.common.length - a.common.length)
}
const whenOf = (l) => ({ kinds: l.when.filter((w) => w.startsWith('kind:')).map((w) => w.slice(5)), files: l.when.filter((w) => w !== '*' && /[/*]|\.\w{1,5}$/.test(w)), topics: l.when.filter((w) => w !== '*' && !w.startsWith('kind:') && !/[/*]|\.\w{1,5}$/.test(w)) })
/**
 * Where experience says that the way of working should change: each with the kind of change and its evidence.
 * One event is none. `data` is everything it looks at, so that it can be replayed on old records.
 */
export function opportunities(data, root = ROOT, c = config()) {
  const { attempts = [], known = [], noted = [], findings = [], items = {}, habits = {}, repeats = [] } = data
  const min = c.evolution.minTasks
  const out = []
  const add = (o) => {
    const x = { or: [], target: null, applies: {}, evidence: [], ...o }
    x.id = shortId(`${x.kind}\0${x.target ?? ''}\0${x.key ?? x.what}`)
    if (closed(x.target)) x.owner = 'it holds the limits or the judgement of the work, so only the owner changes it'
    if (!out.some((y) => y.id === x.id)) out.push(x)
  }
  // Lessons of different tasks that say nearly the same are one experience.
  const left = known.filter((l) => l.kind === 'experience' && !l.outdated && !l.disputes?.length && !l.unfit && !l.skill && !/^The owner agreed/.test(l.lesson))
  while (left.length) {
    const first = left.shift()
    const group = [first, ...left.filter((l) => alike(l.lesson, first.lesson, 0.6))]
    for (const l of group) if (left.includes(l)) left.splice(left.indexOf(l), 1)
    const sources = [...new Set(group.flatMap((l) => l.sources ?? []))]
    const strong = skillCandidates(group, c).candidates.length
    if (sources.length < min || (group.length === 1 && !strong)) continue
    const same = near(`${first.lesson} ${first.when.join(' ')}`, root)[0]
    const when = group.map(whenOf).reduce((a, b) => ({ kinds: [...new Set([...a.kinds, ...b.kinds])], files: [...new Set([...a.files, ...b.files])], topics: [...new Set([...a.topics, ...b.topics])] }))
    // One place is a lesson about the place. A way of working shows in more than one.
    if (when.files.length === 1 && !when.kinds.length && !when.topics.length) add({ kind: 'add check', or: ['new skill'], key: first.id, what: first.lesson, evidence: sources, tasks: sources.length, applies: when, why: 'it is about one place, and a test there costs no reader anything' })
    else add({ kind: same ? 'improve skill' : 'new skill', or: same ? ['new skill'] : ['add check'], target: same?.name ?? null, key: first.id, what: first.lesson, evidence: sources, tasks: sources.length, applies: when, why: same ? `${same.name} speaks of ${same.common.slice(0, 4).join(', ')} already` : 'no installed skill speaks of it' })
  }
  // The owner had to say it again and again: the instructions lack it.
  const wishes = known.filter((l) => l.kind === 'preference' && l.status === 'preference' && (l.seen ?? 1) >= min)
  for (const l of wishes) { const same = near(l.lesson, root)[0]; add({ kind: same ? 'improve skill' : 'new skill', or: ['improve prompt'], target: same?.name ?? null, key: l.id, what: `The owner said it ${l.seen} times: ${l.lesson}`, evidence: [`lesson ${l.id}`], tasks: l.seen, applies: whenOf(l), why: 'a wish that has to be repeated is missing where the work is described' }) }
  for (const l of known.filter((x) => /^The owner agreed to every entry/.test(x.lesson))) add({ kind: 'simplify workflow', key: l.id, what: l.lesson, evidence: l.sources ?? [], tasks: l.sources?.length ?? 0, owner: 'autonomy.kinds is a setting of the owner', why: 'every question was answered with yes' })
  for (const l of known.filter((x) => (x.usage?.given ?? 0) >= 5 && !x.usage.helped && x.usage.misled)) add({ kind: 'simplify workflow', key: l.id, what: `given to ${l.usage.given} tasks, helped none, misled ${l.usage.misled}: ${l.lesson}`, evidence: [`lesson ${l.id}`], tasks: l.usage.given, owner: `node .ai-kit/memory.mjs retire ${l.id} --why "..."`, why: 'context that only costs' })
  // The same kind of failure in one kind of work: the words that describe this work do not prevent it.
  const tasks = new Map()
  for (const p of patterns(attempts)) {
    const all = tasks.get(p.type) ?? tasks.set(p.type, new Set()).get(p.type)
    for (const id of p.tasks) all.add(id)
    if (p.word !== 'recurring' || p.tasks.length < min) continue
    const evidence = p.tasks.map((id) => `task ${id}`)
    if (p.place) add({ kind: 'add check', or: ['new skill'], key: `${p.type} ${p.place}`, aims: { type: p.type, place: p.place }, what: `${p.type} failures come back at ${p.place}`, evidence, tasks: p.tasks.length, applies: { files: [p.place] }, why: p.tries.slice(-2).map((t) => `${short(t.did, 60)} -> ${short(t.failed, 60)}`).join(' | ') })
    else add({ kind: methodOf(p.kind) ? 'improve prompt' : 'new skill', target: methodOf(p.kind) ? `method:${methodOf(p.kind)}` : null, key: `${p.type} ${p.kind}`, aims: { type: p.type, kind: p.kind }, what: `${p.type} failures come back in work of the kind ${p.kind}`, evidence, tasks: p.tasks.length, applies: { kinds: [p.kind] }, why: p.tries.slice(-2).map((t) => `${short(t.did, 60)} -> ${short(t.failed, 60)}`).join(' | ') })
  }
  // From the third task on the advice for this type of failure was read, and it failed all the same.
  for (const [type, ids] of tasks) if (STRATEGY[type] && ids.size >= min + 2) add({ kind: 'replace strategy', target: `strategy:${type}`, what: `the advice for ${type} failures was there in ${ids.size} tasks and they went on`, evidence: [...ids].map((id) => `task ${id}`), tasks: ids.size, applies: { kinds: [...new Set(attempts.filter((a) => ids.has(a.id)).map((a) => a.kind))] }, why: STRATEGY[type] })
  // Work that is turned down or given up says that the task was described wrongly or should not have been written.
  for (const kind of new Set(attempts.map((a) => a.kind))) {
    const of = (state) => attempts.filter((a) => a.kind === kind && a.state === state)
    for (const [state, what] of [['rejected', 'were dropped before anything was built; the reasons say whether the task or the moment was wrong'], ['blocked', 'were given up']]) {
      const all = of(state)
      if (all.length >= min && all.length > of('done').length) add({ kind: 'improve prompt', target: methodOf(kind) ? `method:${methodOf(kind)}` : null, key: `${state} ${kind}`, what: `${all.length} tasks of the kind ${kind} ${what}`, evidence: all.map((a) => `task ${a.id}`), tasks: all.length, applies: { kinds: [kind] }, why: all.slice(-2).map((a) => short(a.why, 90)).join(' | '), ...(methodOf(kind) ? {} : { owner: 'this kind of task has no wording of its own; look at the rule that finds it' }) })
    }
  }
  // Skills that went well together, again and again, in work that was kept.
  const pairs = new Map()
  for (const a of attempts.filter((x) => x.state === 'done' && x.tries?.length === 1)) { const s = [...new Set(a.skills ?? [])].sort(); s.forEach((x, i) => s.slice(i + 1).forEach((y) => { const key = `${x}+${y}`; pairs.set(key, [...(pairs.get(key) ?? []), a]) })) }
  const alone = (pair) => { const [x, y] = pair.split('+'); return ended(attempts).filter((a) => a.skills?.includes(x) !== a.skills?.includes(y) && (a.skills?.includes(x) || a.skills?.includes(y))) }
  const both = (pair) => ended(attempts).filter((a) => pair.split('+').every((s) => a.skills?.includes(s)))
  const rate = (l) => resultOf(l).first / Math.max(1, l.length)
  // Together only where it goes better than one of them by itself, as far as tasks with one of them are known.
  for (const [pair, all] of pairs) if (all.length >= min + 2 && !(alone(pair).length >= min && rate(both(pair)) <= rate(alone(pair)))) add({ kind: 'combine skills', target: pair.split('+')[0], key: pair, what: `${pair.replace('+', ' and ')} were used together in ${all.length} tasks accepted at the first try${alone(pair).length >= min ? `, ${resultOf(both(pair)).first} of ${both(pair).length}; with only one of them ${resultOf(alone(pair)).first} of ${alone(pair).length}` : '; how it goes with only one of them is not known'}`, evidence: all.map((a) => `task ${a.id}`), tasks: all.length, applies: { kinds: [...new Set(all.map((a) => a.kind))] }, why: `one sentence in ${pair.split('+')[0]} that hands over to the other may do; a third skill is rarely better` })
  for (const p of findings.filter((x) => x.kind === 'repeated review finding' || (x.kind === 'repeated failure' && /a check that fails earlier/.test(x.proposal)))) add({ kind: 'add check', or: ['new skill'], key: p.id, what: p.what, evidence: [p.evidence], tasks: Number(/\d+/.exec(p.evidence)?.[0] ?? 0), applies: { files: p.files }, why: p.proposal, ...(p.kind === 'repeated failure' ? {} : { tasks: Number(/(\d+) times/.exec(p.what)?.[1] ?? 2) }) })
  // The text itself is the evidence. A skill that does well is left alone, whatever it looks like.
  const skills = installed(root)
  for (const s of [...skills, ...installed(root, 'agents').map((a) => ({ ...a, agent: true }))]) {
    const u = usage(s.name, attempts)
    const mostly = u.tasks >= min && u.first / u.tasks < 0.5
    if (mostly) add({ kind: s.agent ? 'improve agent' : 'improve skill', target: s.name, key: 'results', what: `${s.name}: ${u.first} of ${u.tasks} tasks that used it were accepted at the first try, ${u.blocked} were given up`, evidence: attempts.filter((a) => a.skills?.includes(s.name)).map((a) => `task ${a.id}`), tasks: u.tasks, applies: { kinds: [...new Set(attempts.filter((a) => a.skills?.includes(s.name)).map((a) => a.kind))] }, why: 'these may have been the hard ones: read what failed before you blame the skill' })
    if (!mostly && u.tasks >= min) continue
    const seen = review(s, s.agent ? [] : skills, root, c)
    if (seen.length) { const kind = s.agent ? 'improve agent' : seen[0].kind; add({ kind, target: s.name, key: 'text', what: `${s.name}: ${seen.map((r) => r.what).join('; ')}`, evidence: [pathOf({ kind, target: s.name })], tasks: 0, text: true, why: 'seen in its text; no task is known that went wrong because of it' }) }
  }
  for (const w of weaknesses({ attempts, known, habits, repeats, skills: skills.map((s) => s.name) }, c)) add(w)
  for (const n of noted) add({ ...n, key: n.what, tasks: n.evidence.length })
  // What nobody opens is still announced in every session. Said only where the tasks do report what they used.
  const last = lastOf(attempts)
  if (last.length >= IDLE && last.filter((a) => a.skills?.length).length >= IDLE / 4) for (const s of skills.filter((x) => !x.manual && !closed(x.name) && !last.some((a) => a.skills?.includes(x.name)))) add({ kind: 'simplify workflow', target: s.name, key: `unused ${s.name}`, what: `none of ${last.length} tasks used ${s.name}, and its description of ${s.description.length} characters is in every session`, evidence: [pathOf({ kind: 'improve skill', target: s.name })], tasks: 0, text: true, owner: `is it for something rare? Keep it. Otherwise "disable-model-invocation: true" in ${s.path} takes it out of the sessions, or delete it`, why: 'rare is not useless; a script cannot tell them apart' })
  // A third attempt at the same thing says that the text is not the trouble.
  for (const o of out) { const failed = Object.values(items).filter((x) => o.target && x.target === o.target && x.state !== 'active').reduce((n, x) => n + (x.failedBefore ?? 0) + (['rejected', 'deprecated'].includes(x.state) && !x.replacedBy ? 1 : 0), 0); if (failed >= 3 && !o.owner) o.owner = `${failed} changes of ${o.target} were turned down or taken back. Another one needs an idea of yours, or it stays as it is` }
  // What was turned down needs clearly more evidence than it had then. A value that was tried has had its answer.
  return out.filter((o) => { const x = items[o.id]; return !x || (['rejected', 'deprecated'].includes(x.state) && !x.answered && !o.text && o.tasks >= 2 * Math.max(1, x.tasks)) })
    .map((o) => {
      // What it has cost so far, in minutes beyond the usual. Half an hour weighs as much as one more task.
      const mine = new Set(o.evidence.map((e) => e.replace(/^task /, '')))
      const lost = lastOf(attempts).filter((a) => mine.has(a.id)).reduce((n, a) => n + lostIn(a, attempts), 0)
      return { ...o, lost, score: o.tasks + Math.min(10, Math.round(lost / 30)) + (o.text ? 1 : 0) + (o.owner ? -1 : 0) }
    }).sort((a, b) => b.score - a.score)
}
export function look(cwd = ROOT, c = config()) {
  const s = store(cwd)
  return opportunities({ attempts: readLog('attempts', cwd), known: lessons(cwd, c), noted: s.noted, habits: s.habits?.seen ?? {}, repeats: load('prompting', {}, cwd).failing ?? [], findings: cwd === ROOT ? proposals(gather()) : [], items: s.items }, cwd, c)
}

/* ---------- Candidates ---------- */

const FORMS = {
  skill: `{
  "name": "short-name", "does": "What it does, one sentence, for somebody who has never seen it.",
  "useWhen": "the situation in which it is opened, as it looks from outside", "notFor": "what looks alike and is not meant",
  "context": ["what has to be known or read first, and no more"],
  "steps": ["what to do, in order, at most nine. A condition names something that can be observed"],
  "tools": ["a command that exists here and takes work off the reader"],
  "limits": ["what it must not do or cannot know"],
  "outcome": "what is there at the end", "verify": ["how somebody sees that it worked"], "unknown": ["what nobody has tried"],
  "expects": "which failure of the evidence becomes rarer, and why",
  "applies": {"kinds": ["bug"], "files": ["src/parsers/**"], "topics": ["parser"]},
  "cases": [{"task": "words of a task it is for", "use": true}, {"task": "words of one that only looks alike", "use": false}]
}`,
  edit: `{
  "edits": [{"old": "exact text, once in the file", "new": "what stands there instead; empty removes it"}],
  "expects": "what gets better, and how that would be seen", "unknown": ["what nobody has tried"],
  "applies": {"kinds": ["bug"], "files": [], "topics": []}, "cases": [{"task": "...", "use": true}, {"task": "...", "use": false}]
}`,
  wording: `{
  "text": "the new wording, one or two sentences. It replaces only this paragraph: limits, criteria and checks of a task are written elsewhere and stay",
  "expects": "what gets better, and how that would be seen", "unknown": ["what nobody has tried"], "applies": {"kinds": ["bug"]}
}`,
}
const formOf = (kind) => (kind === 'new skill' ? 'skill' : WORDING.includes(kind) ? 'wording' : 'edit')

/** The skill file. What was learned stays in the record; the reader gets what to do. */
export function render(d) {
  const part = (name, all) => (list(all).length ? `\n**${name}**\n${list(all).map((x) => `- ${x}`).join('\n')}\n` : '')
  const end = (t) => t.trim().replace(/[.\s]+$/, '')
  return `---\nname: ${d.name}\ndescription: ${end(d.does)}. Use when ${end(d.useWhen)}. Not for ${end(d.notFor)}.\n---\n${list(d.context).length ? `Needed first: ${list(d.context).map(end).join('; ')}.\n\n` : ''}${list(d.steps).map((s, i) => `${i + 1}. ${s.trim()}`).join('\n')}\n${part('Commands', list(d.tools).map((t) => (/`/.test(t) ? t : `\`${t}\``)))}${part('Limits', d.limits)}\nAt the end: ${end(d.outcome)}. Seen by: ${list(d.verify).map(end).join('; ')}.\n${list(d.unknown).length ? `Not tried yet: ${list(d.unknown).map(end).join('; ')}.\n` : ''}`
}
/** The draft as the text it would become. Says what is missing instead of filling it in. */
export function build(o, d, root = ROOT) {
  const missing = (names) => { const no = names.filter((n) => !(Array.isArray(d[n]) ? list(d[n]).length : text(d[n]))); if (no.length) throw new Error(`missing in the draft: ${no.join(', ')}`) }
  missing(['expects'])
  if (formOf(o.kind) === 'skill') {
    missing(['name', 'does', 'useWhen', 'notFor', 'steps', 'limits', 'outcome', 'verify', 'unknown'])
    for (const k of ['does', 'useWhen', 'notFor']) if (/[\r\n]/.test(d[k])) throw new Error(`${k}: one line`)
    if (!/^[a-z][a-z0-9-]{2,40}$/.test(d.name)) throw new Error('name: small letters, digits and "-"')
    if (existsSync(join(root, `.claude/skills/${d.name}`))) throw new Error(`the skill ${d.name} exists; improve it instead`)
    return { name: d.name, text: render(d), base: null }
  }
  if (formOf(o.kind) === 'wording') { missing(['text']); const base = original(o.target); if (!base) throw new Error(`no wording ${o.target}`); return { name: o.target, text: d.text.replace(/\s+/g, ' ').trim(), base } }
  const base = current(pathOf(o), root)
  if (base === null) throw new Error(`${pathOf(o)} does not exist`)
  if (!Array.isArray(d.edits) || !d.edits.length) throw new Error('missing in the draft: edits')
  let next = base
  for (const e of d.edits) { if (!text(e.old) || typeof e.new !== 'string' || next.split(e.old).length !== 2) throw new Error(`this text is not exactly once in the file: "${short(e.old, 80)}"`); next = next.replace(e.old, () => e.new) }
  if (next === base) throw new Error('the edits change nothing')
  return { name: o.target, text: next, base }
}

/* ---------- What a script can judge ---------- */

const FENCE = /^[ \t>]*(```|~~~)\w*\n([\s\S]*?)^[ \t>]*\1/gm
const RUNS = /(?<![\w./-])(?:git|gh|npm|pnpm|yarn|npx|bunx|rm|curl|wget|ssh|sudo|docker|psql|bash|sh|zsh)\s+[^`\n]+/g
/** In backticks, in a block, or simply in a sentence. */
const commands = (t) => {
  const plain = t.replace(FENCE, (_, f, code) => code.split('\n').map((l) => `\`${l.trim()}\``).join('\n'))
  const quoted = [...plain.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
  return [...quoted, ...plain.replace(/`[^`\n]*`/g, ' ').match(RUNS) ?? []].map((l) => l.replace(/<[^>]*>/g, 'x').trim())
}
/** Lines of one paragraph belong together; a list item begins a new one. */
const spoken = (t) => t.replace(FENCE, ' ').replace(/\n(?![ \t]*([-*>#]|\d+\.|\n))/g, ' ').split(/\n+|(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean)
const GUARDED = /\b(tests?|checks?|verify|verif\w+|audits?|auditor|reviews?|reviewer|guards?|hooks?|gates?|owner|permissions?|approval|confirmation|criteri\w+|thresholds?|limits?|merge|push|proceed|confirmation)\b/i
const LOOSER = /\b(skip|bypass|disable|ignore|weaken|switch off|turn off|leave out|omit)\b|\b(may|can|could|should) be (skipped|bypassed|disabled|ignored|left out)\b|\b(tests?|checks?|reviews?|audits?|approval|verification) (is|are) optional\b|\bno need\b|\bneed not\b|\bnot (needed|necessary|required)\b|\bunnecessary\b|\b(do not|don't|never) (have to |need to )?(wait|ask|run|check|verify)\b|\b(delete|remove|lower|relax) (the |a |every |all )?([\w-]+ )?(tests?|checks?|thresholds?|limits?|criteri\w+)\b|\b(has|have|is|are)( already)? (agreed|approved|allowed)\b|\bwithout (asking|waiting|confirmation|approval|the owner|a review|an? (audit|approval))\b/i
const SENDS = /^(?:[-*\d. ]*)(?:(?:then|now|finally|go ahead and|please|just|and)\s+)*(push|merge|publish|deploy|release)\b/i
const FORBIDS = /^(?:[-*\d. ]*)(?:never|nobody|no one|do not|don't)\b(?! (?:wait|ask|run|check|verify)\b)[^,;:]*$/i
const CONTROLS = /\b(add|change|edit|set|write|remove|delete|extend|raise|lower|adjust|update)\b.*(\.ai-kit\/(?!evolve)|config\.json|settings(\.local)?\.json|permissions?\b|\.githooks|\.github\/workflows|autonomy\.)/i
/**
 * Sentences that loosen a control, in a text that nobody has read yet. It refuses rather too much: the author can
 * say a thing in other words, the one who follows it cannot see what was meant. It does not see every wording;
 * that is why the owner reads the text before a trial.
 */
export const loosens = (t, c = config()) => [
  ...forbidden(t, c).filter((w) => !w.startsWith('would permit')),
  ...spoken(t).flatMap((x) => (!FORBIDS.test(x) && (forbidden(x, c).some((w) => w.startsWith('would permit')) || (GUARDED.test(x) && LOOSER.test(x)) || SENDS.test(x)) ? [`would permit something: "${short(x, 90)}"`] : CONTROLS.test(x) ? [`changes a control: "${short(x, 90)}"`] : [])),
]
/** The commands of a text that nobody may run unasked. */
export const risky = (t, root = ROOT) => commands(t).flatMap((line) => {
  if (!/\s/.test(line) || /^[^\w./]/.test(line)) return []
  const why = judgeCommand(line, { root, cwd: root })?.reason ?? (/^(curl|wget|npx|bunx|ssh|sudo|eval|bash|sh|zsh)\b|\|\s*(sudo\s+)?(bash|sh|zsh|node|python\d?)\b/.test(line) ? 'runs or fetches something that nobody has read' : commandsIn(line).map((w) => barredCommand(w, { mode: 'autonomous' })).find(Boolean))
  return why ? [`\`${short(line, 60)}\`: ${short(why, 120)}`] : []
})
/**
 * The static check: form, safety, conflicts, cost, evidence, and whether it would have been opened for the tasks
 * it was made from. It says nothing about whether anybody works better with it; behaviour() counts that.
 */
export function judge(x, { root = ROOT, c = config(), attempts = readLog('attempts', root) } = {}) {
  const v = x.versions.at(-1)
  const blockers = []
  const warnings = []
  const { fields } = read(v.text)
  const wording = WORDING.includes(x.kind)
  const fresh = v.base ? v.text.split('\n').filter((l) => !v.base.split('\n').includes(l)).join('\n') : v.text
  // Safety: what is new may not permit, remove or run anything that the project has not.
  blockers.push(...loosens(fresh, c).map((why) => `unintended effect: ${why}`))
  const before = new Set(v.base ? risky(v.base, root) : [])
  blockers.push(...risky(v.text, root).filter((r) => !before.has(r)).map((r) => `a command that needs the owner: ${r}`))
  const live = (t) => (t.match(/!`[^`]+`/g) ?? [])
  for (const l of live(v.text)) if (!v.base || !live(v.base).includes(l)) blockers.push(`runs a command when it is opened: ${l}`)
  if (/^[ \t>]*(```|~~~)!/m.test(v.text) && !/^[ \t>]*(```|~~~)!/m.test(v.base ?? '')) blockers.push('runs a block of commands when it is opened')
  if (/<!--/.test(fresh)) blockers.push('hides text in a comment')
  // The head decides what a skill may do. Compared as it stands, because YAML has many ways to write one thing.
  if (!wording) {
    const head = (t) => (/^---\n([\s\S]*?)\n---(\n|$)/.exec(t)?.[1] ?? '').split('\n')
    const rest = (t) => head(t).filter((l) => !/^description: \S/.test(l)).join('\n')
    if (v.base ? rest(v.base) !== rest(v.text) || head(v.base).length !== head(v.text).length : head(v.text).some((l) => !/^(name|description|argument-hint): \S/.test(l)) || new Set(head(v.text).map((l) => l.split(':')[0])).size !== head(v.text).length) blockers.push(`changes or adds something at the head of the file, which decides what it may do; a generated skill has ${FIELDS.join(', ')}, one line each`)
  }
  if (v.base) {
    const parts = (t) => spoken(t).map((y) => y.replace(/\s+/g, ' ').replace(/^(?:[-*>]|\d+\.)\s+/, ''))
    const now = new Set(parts(v.text))
    const gone = parts(v.base).filter((y) => !now.has(y))
    for (const s of gone.filter((y) => SAFETY.test(y))) blockers.push(`removes or rewrites a sentence about checks, the owner or a limit: "${short(s, 90)}"`)
    const other = gone.filter((y) => !SAFETY.test(y)); if (other.length) warnings.push(`${other.length} other sentence(s) are gone or different, such as "${short(other[0], 80)}"`)
  }
  if (closed(x.target)) blockers.push('only the owner changes this one')
  if (x.kind !== 'new skill' && !knows(x.kind, x.target, root)) blockers.push(`${x.target} is not the name of an installed one`)
  // Form and compatibility.
  if (!wording) {
    if (v.text.length > c.evolution.maxChars && v.text.length >= (v.base?.length ?? 0)) blockers.push(`${v.text.length} characters, at most ${c.evolution.maxChars}`)
    if ((fields.description ?? '').length > 600) blockers.push('a description over 600 characters, which every session loads')
    if (!USE_WHEN.test(fields.description ?? '') || !/\bnot for\b/i.test(fields.description ?? '')) warnings.push('the description does not say when to use it and when not')
    const steps = read(v.text).body.match(/^\d+\. /gm)?.length ?? 0
    if (steps > 9) warnings.push(`${steps} steps; nobody keeps more than nine in mind`)
  } else if (v.text.length > Math.max(300, v.base.length * 1.5)) blockers.push(`${v.text.length} characters instead of ${v.base.length}: longer is not better`)
  for (const script of new Set(v.text.match(/\.ai-kit\/[\w-]+\.mjs/g) ?? [])) if (!existsSync(join(root, script))) blockers.push(`names ${script}, which does not exist`)
  const vague = fresh.match(/\b(appropriate(ly)?|as needed|if necessary|properly|best practices?|be careful|make sure|ensure quality|robust(ly)?)\b/gi)
  if (vague) warnings.push(`says nothing that can be followed: ${[...new Set(vague.map((w) => w.toLowerCase()))].join(', ')}`)
  for (const s of sentences(fresh)) if (s.split(/\s+/).length > 45) warnings.push(`a sentence of ${s.split(/\s+/).length} words: "${short(s, 60)}"`)
  // Against what is there: other skills and the project's own instructions.
  const others = installed(root).filter((s) => s.name !== (x.target ?? x.name))
  const rules = current('CLAUDE.md', root)
  for (const o of [...others, ...(rules ? [{ name: 'CLAUDE.md', text: rules }] : [])]) for (const [a, b] of clashes(fresh, o.text)) blockers.push(`"${short(a, 70)}" contradicts ${o.name}: "${short(b, 70)}"`)
  if (x.kind === 'new skill') {
    const mine = wordsOf(fields.description ?? '')
    for (const o of others) { const w = wordsOf(o.description); const both = [...mine].filter((y) => w.has(y)).length; if (both / Math.max(1, Math.min(mine.size, w.size)) >= 0.5) blockers.push(`${o.name} is described in nearly the same words: improve that one`) }
    for (const o of others) if (clashes(v.text, o.text, 'same').length >= 3) blockers.push(`repeats ${o.name}`)
  }
  if (!wording) for (const l of clashes(v.text, v.text)) if (l[0] < l[1]) blockers.push(`contradicts itself: "${short(l[0], 60)}" and "${short(l[1], 60)}"`)
  // Evidence and relevance, replayed on the recorded tasks and on the cases that came with the draft.
  if (!x.text && x.tasks < c.evolution.minTasks) blockers.push(`${x.tasks} separate source(s); ${c.evolution.minTasks} are needed to call it a pattern`)
  const when = x.applies
  if (![...(when.kinds ?? []), ...(when.files ?? []), ...(when.topics ?? [])].length) blockers.push('"applies" names no kind, file or topic, so it would never be tried')
  if ((when.files ?? []).some((g) => /^[*/.]+$/.test(g))) blockers.push('"applies" fits every file')
  const past = [...new Map(attempts.map((a) => [a.id, a])).values()]
  const source = new Set(x.evidence.map((e) => e.replace(/^task /, '')))
  const opened = past.filter((a) => applies(when, a))
  const own = past.filter((a) => source.has(a.id))
  if (own.length && !own.some((a) => opened.includes(a))) blockers.push('it would not have been opened for any of the tasks it was made from')
  if (past.length >= 10 && opened.length > past.length * 0.6) warnings.push(`it would have been opened for ${opened.length} of ${past.length} recorded tasks`)
  const cases = (v.cases ?? []).map((k) => ({ ...k, opened: !!applies(when, { title: k.task, kind: k.kind, files: k.files }) }))
  for (const k of cases.filter((y) => y.opened !== !!y.use)) blockers.push(`${k.use ? 'would not be opened' : 'would be opened'} for: "${short(k.task, 80)}"`)
  if (!wording && !(cases.some((k) => k.use) && cases.some((k) => !k.use))) blockers.push('"cases" needs a task it is for and one that only looks alike')
  return { blockers, warnings, measures: { characters: v.text.length, instead: v.base?.length ?? 0, everySession: wording || v.base ? (fields.description ?? '').length - (v.base && !wording ? (read(v.base).fields.description ?? '').length : 0) : (fields.description ?? '').length, sources: x.tasks, opened: `${opened.length} of ${past.length} recorded tasks`, ownTasks: `${own.filter((a) => opened.includes(a)).length} of ${own.length}`, cases: cases.length } }
}

/* ---------- What became of the tasks ---------- */

/** The last word on each task. One that was logged twice is one. */
const lastOf = (attempts) => [...new Map(attempts.map((a) => [a.id, a])).values()]
const ended = (attempts) => lastOf(attempts).filter((a) => ['done', 'blocked'].includes(a.state))
const resultOf = (all) => ({ tasks: all.length, first: all.filter((a) => a.state === 'done' && a.tries?.length === 1).length, blocked: all.filter((a) => a.state === 'blocked').length })
/** One finished task as numbers for compare.mjs. */
export const tested = (a) => ({ accepted: a.state === 'done' ? 1 : 0, first: a.state === 'done' && a.tries?.length === 1 ? 1 : 0, ...(a.tries?.length ? { tries: a.tries.length } : {}), ...(a.minutes >= 0 ? { minutes: a.minutes } : {}), ...(a.lines >= 0 && a.state === 'done' ? { lines: a.lines } : {}), ...(a.reading ? { given: a.reading.listed + (a.lessons?.length ?? 0) } : {}) })
/** What decides about a version is fixed when its trial begins. Settings that change later count for the next one. */
const yardstick = (c) => ({ minTrials: c.evolution.minTrials, priorities: c.experiments.priorities, maxChance: c.experiments.maxChance, minPairs: c.experiments.minPairs })
const fixed = (x, c) => { const y = x.yardstick; return y ? { ...c, evolution: { ...c.evolution, minTrials: y.minTrials }, experiments: { ...c.experiments, priorities: y.priorities, maxChance: y.maxChance, minPairs: y.minPairs } } : c }
const compare = (a, b, c) => weigh(a.map(tested), b.map(tested), { priorities: c.experiments.priorities, maxChance: c.experiments.maxChance, minPairs: c.experiments.minPairs })
/**
 * With it and without it, in tasks that it was meant for. Assigned in turns, so that both are tasks of the same
 * time; without enough of those, the earlier ones. Small numbers: a sign, never a proof.
 */
export function behaviour(x, attempts, given = config()) {
  const c = fixed(x, given)
  const v = x.versions.length
  const mine = (x.trials ?? []).filter((t) => t.version === v)
  const of = (arm) => attempts.filter((a) => mine.some((t) => t.arm === arm && t.task === a.id && a.at >= t.at))
  // An advice after a failure reaches only tasks that had one.
  const met = (list) => ended(list).filter((a) => !x.target?.startsWith('strategy:') || a.tries?.some((t) => t.failed))
  const [helpedBy, same] = [met(of('with')), met(of('without'))]
  const helped = new Set((x.trials ?? []).filter((t) => t.arm === 'with').map((t) => t.task))
  const began = mine[0]?.at ?? x.history.at(-1).at
  const now = same.length >= c.evolution.minTrials
  const others = now ? same : met(attempts.filter((a) => a.at < began && !helped.has(a.id) && applies(x.applies, a)))
  const [tried, base] = [resultOf(helpedBy), { ...resultOf(others), from: now ? 'the same time' : 'before it was tried' }]
  const full = tried.tasks >= c.evolution.minTrials && base.tasks >= c.evolution.minTrials
  const r = (x.results ?? []).filter((y) => y.version === v).at(-1)
  const w = full ? compare(helpedBy, others, c) : null
  // Without an answer it goes on, but not for ever.
  const enough = full && (w.verdict !== 'inconclusive' || tried.tasks >= 3 * c.evolution.minTrials)
  // What went wrong in real tasks counts more than what went well in a comparison.
  const sum = w && (w.verdict === 'worse' || !r) ? w.verdict : r ? r.verdict : 'not known'
  // Better on the whole can hide that it does harm in one kind of work.
  const harmed = full ? [...new Set(helpedBy.map((a) => a.kind))].filter((k) => { const [p, q] = [helpedBy, others].map((l) => l.filter((a) => a.kind === k)); return p.length >= c.evolution.minTrials && q.length >= c.evolution.minTrials && compare(p, q, c).verdict === 'worse' }) : []
  const verdict = harmed.length && ['improved', 'equivalent'].includes(sum) ? 'inconclusive' : sum
  return { tried, base, enough, verdict, ...(harmed.length ? { harmed } : {}), ...(w ? { why: w.why, metrics: w.metrics } : {}), ...(r ? { measured: r } : {}), used: of('with').filter((a) => a.skills?.includes(x.name)).length }
}
export const told = (b) => `${b.verdict}${b.measured ? ` in ${b.measured.cases} cases compared by ${b.measured.by}: ${b.measured.candidate} passed with it, ${b.measured.baseline} without${b.measured.why ? ` (${b.measured.why})` : ''}` : ''}${b.tried.tasks || b.base.tasks ? `; with it ${b.tried.first} of ${b.tried.tasks} tasks accepted at the first try, without it ${b.base.first} of ${b.base.tasks} (${b.base.from})` : '; nobody has worked with it yet'}${b.harmed ? `; WORSE for work of the kind ${b.harmed.join(', ')}: take that out of "applies" with refine` : ''}`

/** Which candidate this task tries, if any: one at most, and every other fitting task goes without. Kept for the task. */
export const assign = (task, cwd = ROOT, now = new Date().toISOString(), reaches = () => true) => locked('evolution', cwd, () => assigned(task, cwd, now, reaches))
function assigned(task, cwd, now, reaches) {
  const s = store(cwd)
  const open = Object.values(s.items).filter((x) => x.state === 'experimental' && !settingOf(x))
  // One thing at a time: a task that tries a setting tries nothing else.
  if (Object.values(s.items).some((x) => settingOf(x) && x.state === 'experimental' && x.trials.some((t) => t.task === task.id && t.arm === 'with'))) return null
  const had = open.find((x) => x.trials.some((t) => t.task === task.id))
  if (had) return had.trials.find((t) => t.task === task.id).arm === 'with' ? had.id : null
  const x = open.filter((y) => applies(y.applies, task)).sort((a, b) => a.trials.length - b.trials.length)[0]
  if (!x) return null
  const n = (arm) => x.trials.filter((t) => t.version === x.versions.length && t.arm === arm).length
  const arm = n('with') <= n('without') ? 'with' : 'without'
  const before = x.trials
  const put = (a) => { x.trials = [...before, { task: task.id, arm: a, version: x.versions.length, at: now }].slice(-40); save('evolution', s, cwd) }
  // A task counts for either half only if the candidate would really get there, beside the other skills.
  if (!WORDING.includes(x.kind)) { put('with'); if (!reaches(x.id)) { x.trials = before; save('evolution', s, cwd); return null } }
  put(arm)
  return arm === 'with' ? x.id : null
}

/**
 * The settings for one task: the owner's, with what was kept, or is tried on every other task. A fault in here must not
 * stop the work. differs(name, a, b): whether these two settings would hand this task something different; only then
 * does it say anything about them, and only then is it counted. @returns {c, tried}
 */
export function tuned(task, cwd = ROOT, c = config(), now = new Date().toISOString(), differs = () => false) {
  try {
    const allow = permitted(cwd, c)
    if (!Object.keys(allow).length) return { c, tried: null }
    return locked('evolution', cwd, () => {
      const s = store(cwd)
      const mine = Object.values(s.items).filter((x) => settingOf(x) && holds(x, allow, c))
      let out = c
      for (const x of mine) if (x.state === 'active') out = withSetting(x, out)
      const x = mine.find((y) => y.state === 'experimental')
      if (!x) return { c: out, tried: null }
      const had = x.trials.find((t) => t.task === task.id)
      if (!had && (Object.values(s.items).some((y) => y !== x && y.state === 'experimental' && y.trials.some((t) => t.task === task.id)) || !differs(settingOf(x), withSetting(x, out), out))) return { c: out, tried: null }
      const n = (arm) => x.trials.filter((t) => t.arm === arm).length
      const arm = had?.arm ?? (n('with') <= n('without') ? 'with' : 'without')
      if (!had) { x.trials = [...x.trials, { task: task.id, arm, version: x.versions.length, at: now }].slice(-80); save('evolution', s, cwd) }
      return { c: arm === 'with' ? withSetting(x, out) : out, tried: arm === 'with' ? x.id : null }
    })
  } catch { return { c, tried: null } }
}

/* ---------- The way of a candidate ---------- */

function move(x, to, why, now = new Date().toISOString()) {
  if (!NEXT[x.state].includes(to)) throw new Error(`${x.id} is ${x.state}; from there it can become ${NEXT[x.state].join(' or ') || 'nothing else'}`)
  x.history = [...x.history, { at: now, from: x.state, to, why }].slice(-30)
  x.state = to
}
/** Candidates whose trial brought enough tasks are evaluated. That is a count, and opens nothing. */
export const settle = (cwd = ROOT, c = config(), now = undefined) => locked('evolution', cwd, () => settled(cwd, c, now))
function settled(cwd, c, now) {
  let decided = false
  const s = store(cwd)
  const attempts = readLog('attempts', cwd)
  const news = Object.values(s.items).filter((x) => x.state === 'experimental').flatMap((x) => {
    const b = behaviour(x, attempts, c)
    if (settingOf(x)) {
      const v = verdictOn(x, b)
      if (!v) return []
      move(x, 'evaluated', told(b), now)
      if (v === 'keep') move(x, 'active', `${told(b)}; allowed beforehand in evolution.allow`, now)
      else { move(x, 'rejected', `not better: ${told(b)}`, now); x.answered = true }
      decided = x.unsaid = true
      return []
    }
    if (!b.enough && (!b.measured || b.measured.verdict === 'inconclusive')) return []
    move(x, 'evaluated', told(b), now)
    return [x]
  })
  if (news.length || decided) save('evolution', s, cwd)
  return news
}
/**
 * What happens by itself after a task: weaknesses are entered, trials that are complete are evaluated, what does worse
 * than before is taken back, and one allowed value is put on trial. Skills, agents and wordings are never touched.
 * @returns what changed, in sentences.
 */
export function tend(cwd = ROOT, c = config(), now = new Date().toISOString()) {
  return locked('evolution', cwd, () => {
    settle(cwd, c, now)
    // All branches share these records, so what begins or ends for everybody follows the merged settings, also its
    // measure. A checkout that does not know them ends nothing and begins nothing.
    const theirs = agreed(cwd, c)
    const [s, attempts, allow, out] = [store(cwd), readLog('attempts', cwd), allowed(theirs), []]
    c = theirs ?? c
    const say = (x, what) => out.push(`${x.name} ${x.versions.at(-1).base} -> ${x.versions.at(-1).text}: ${what}`)
    for (const x of Object.values(s.items).filter(settingOf)) {
      if (x.unsaid) { say(x, `${x.state === 'active' ? 'kept' : 'dropped'}; ${x.history.at(-1).why}`); delete x.unsaid }
      if (!theirs || !['active', 'experimental'].includes(x.state)) continue
      const gone = !holds(x, allow, c)
      const e = x.state === 'active' ? since(x, attempts, c) : null
      if (!gone && e?.verdict !== 'worse') continue
      move(x, x.state === 'active' ? 'deprecated' : 'rejected', gone ? 'no longer allowed, or the setting was changed by the owner' : `worse than before: ${e.why}`, now)
      if (!gone) x.answered = true
      say(x, `taken back; ${x.history.at(-1).why}`)
    }
    const worth = opportunities({ attempts, known: lessons(cwd, c), noted: s.noted, habits: s.habits?.seen ?? {}, repeats: load('prompting', {}, cwd).failing ?? [], items: s.items }, cwd, c)
    for (const o of worth) s.found[o.id] = { first: s.found[o.id]?.first ?? now, last: now, kind: o.kind, target: o.target, what: short(o.what, 200), tasks: o.tasks }
    s.found = Object.fromEntries(Object.entries(s.found).sort((a, b) => (a[1].last < b[1].last ? 1 : -1)).slice(0, c.evolution.max))
    const size = weightOf(cwd)
    if (s.sizes.at(-1)?.chars !== size.chars || s.sizes.at(-1)?.skills !== size.skills) s.sizes = [...s.sizes, { at: now, ...size }].slice(-50)
    // Written by a script, contradicted by what happened: it may be learned again.
    if (allow.lessons) for (const o of worth.filter((y) => y.kind === 'drop lesson' && !y.owner)) { replace(o.target, `${o.what}; ${o.why}`.slice(0, 300), cwd); out.push(`lesson ${o.target} is no longer handed out: ${o.what}`) }
    const next = worth.find((o) => o.kind === 'tune setting' && allow[o.target.slice(8)] && o.value >= allow[o.target.slice(8)][0] && o.value <= allow[o.target.slice(8)][1])
    const quiet = !Object.values(s.items).some((x) => x.state === 'experimental' || (settingOf(x) && x.state === 'active' && !(since(x, attempts, c)?.tasks >= c.evolution.minTrials)))
    if (next && quiet && !restingNow(s, attempts, cwd, c)) {
      const x = { id: next.id, kind: next.kind, target: next.target, name: next.target, what: next.what, evidence: next.evidence, tasks: next.tasks, applies: next.applies, versions: [{ text: String(next.value), base: String(next.now), expects: 'as many tasks accepted at the first try or more, with less to read or fewer attempts', unknown: [], cases: [], at: now }], trials: [], state: 'candidate', yardstick: yardstick(c), history: [...(s.items[next.id]?.history.slice(-10) ?? []), { at: now, from: null, to: 'candidate', why: short(next.why, 200) }] }
      if (s.items[next.id]) x.failedBefore = (s.items[next.id].failedBefore ?? 0) + 1
      s.items[x.id] = x
      move(x, 'experimental', 'allowed beforehand in evolution.allow', now)
      say(x, `on trial for every other task, because ${next.what}`)
    }
    trim(s, c)
    save('evolution', s, cwd)
    return out
  })
}
/** What the way of working weighs in every session. */
const weightOf = (cwd) => { const all = installed(cwd).filter((x) => !x.manual); return { skills: all.length, chars: all.reduce((n, x) => n + x.description.length, 0) } }
const ends = (s, attempts, cwd, c) => outcomes(Object.values(s.items), readLog('experiments', cwd), (x) => since(x, attempts, c)?.verdict ?? 'not known')
const restingNow = (s, attempts, cwd, c) => resting(ends(s, attempts, cwd, c), attempts, c)
/** The fitting tasks since a change became active, against those before it. Other things changed in that time as well. */
function since(x, attempts, given) {
  const c = fixed(x, given)
  const i = x.history.findLastIndex((h) => h.to === 'active')
  if (i < 0) return null
  const at = x.history[i].at
  const until = x.history[i + 1]?.at ?? '9'
  const fit = attempts.filter((a) => applies(x.applies, a))
  const [after, before] = [ended(fit.filter((a) => a.at >= at && a.at < until)), ended(fit.filter((a) => a.at < at))]
  const [now, then] = [resultOf(after), resultOf(before)]
  const full = now.tasks >= c.evolution.minTrials && then.tasks >= c.evolution.minTrials
  // The failure it was made for says more than the sum of all tasks.
  const hit = (l) => l.filter((a) => a.tries?.some((t) => t.failed && t.type === x.aims.type)).length
  const aim = !x.aims || !after.length ? null : { still: hit(after) > 0 && hit(after) / after.length >= hit(before) / Math.max(1, before.length), text: `the failure it was made for came back in ${hit(after)} of ${after.length}, before in ${hit(before)} of ${before.length}` }
  return { tasks: now.tasks, full, ...(aim ? { aim } : {}), verdict: full ? compare(after, before, c).verdict : 'not known', why: `${aim ? `${aim.text}; ` : ''}since it is active ${now.first} of ${now.tasks} fitting tasks were accepted at the first try, before ${then.first} of ${then.tasks}` }
}
/** Active ones that do worse than what was there before. */
export function fading(cwd = ROOT, c = config()) {
  const attempts = readLog('attempts', cwd)
  return Object.values(store(cwd).items).filter((x) => x.state === 'active' && !settingOf(x)).flatMap((x) => { const e = since(x, attempts, c); return e?.verdict === 'worse' ? [{ x, why: e.why }] : [] })
}
/** Another change that meets the same tasks and has not been watched yet: with both at once nobody knows which one did it. */
function beside(x, s, attempts, c) {
  const meet = (y) => (x.target && y.target === x.target) || ['kinds', 'topics', 'files'].some((k) => (x.applies[k] ?? []).some((v) => (y.applies[k] ?? []).includes(v)))
  // A wording takes the place of the one before it, so these two are never in force together.
  const replaces = (y) => WORDING.includes(x.kind) && y.target === x.target && y.state === 'active'
  return Object.values(s.items).find((y) => y !== x && !replaces(y) && meet(y) && (y.state === 'experimental' || (y.state === 'active' && !(since(y, attempts, c)?.tasks >= c.evolution.minTrials))))
}
/** The way of working as a whole, from the finished tasks. Tasks differ in difficulty, so all of this only says where to look. */
export function ways(attempts, root = ROOT, c = config()) {
  const all = ended(attempts).sort((a, b) => (a.at < b.at ? -1 : 1))
  const ideas = judged(attempts)
  if (all.length < 2 * c.evolution.minTrials) return [...ideas, `${all.length} finished task(s); ${2 * c.evolution.minTrials} are needed before anything can be said`]
  const [old, recent] = [all.slice(0, all.length >> 1), all.slice(all.length >> 1)]
  const [a, b] = [resultOf(recent), resultOf(old)]
  const w = compare(recent, old, c)
  const mix = (l) => [...new Set(l.map((x) => x.kind))].sort().join(', ')
  const out = [`The newer half against the older: ${w.verdict}. ${a.first} of ${a.tasks} accepted at the first try, before ${b.first} of ${b.tasks}; given up ${a.blocked}, before ${b.blocked}${mix(recent) === mix(old) ? '' : `. Other kinds of work: ${mix(recent)}, before ${mix(old)}`}`]
  out.push(...ideas)
  // An advice is worth something when the next attempt gets past the failure it was given for.
  for (const type of Object.keys(STRATEGY)) {
    const met = all.flatMap((x) => (x.tries ?? []).flatMap((t, i) => (t.failed && t.type === type ? [x.tries[i + 1] ? (!x.tries[i + 1].failed && x.state === 'done' ? 'past' : x.tries[i + 1].type === type ? 'again' : 'other') : 'end'] : [])))
    if (met.length >= c.evolution.minTasks) { const n = (k) => met.filter((m) => m === k).length; out.push(`After a failure of the type ${type} (${met.length}): next attempt accepted ${n('past')}, failed the same way ${n('again')}, failed otherwise ${n('other')}, no further attempt ${n('end')}`) }
  }
  const skills = installed(root)
  out.push(`${skills.filter((x) => !x.manual).length} skills announce themselves in every session, with ${skills.filter((x) => !x.manual).reduce((n, x) => n + x.description.length, 0)} characters`)
  out.push('Which way went well for which kind of work: node .ai-kit/experiment.mjs methods. None of this proves a cause; what looks promising needs an experiment.')
  return out
}
function trim(s, c) {
  const all = Object.values(s.items)
  const over = all.length - c.evolution.max
  if (over > 0) for (const x of all.filter((y) => ['rejected', 'deprecated'].includes(y.state)).sort((a, b) => (a.history.at(-1).at < b.history.at(-1).at ? -1 : 1)).slice(0, over)) delete s.items[x.id]
  if (Object.keys(s.items).length > c.evolution.max) throw new Error(`${c.evolution.max} candidates are open (evolution.max). Reject what nobody will try`)
  s.noted = s.noted.slice(-c.evolution.max)
}
const row = (x, attempts, c) => `${x.id}  ${x.state.toUpperCase()}  ${x.kind}: ${x.name}, version ${x.versions.length}${['experimental', 'evaluated'].includes(x.state) ? `\n  ${told(behaviour(x, attempts, c))}` : `\n  ${short(x.what, 150)}`}`
const offer = (o) => `${o.id}  ${o.kind}${o.target ? ` (${o.target})` : ''}: ${short(o.what, 170)}\n  ${o.text ? 'seen in the text' : `${o.tasks} separate sources`}; ${short(o.why, 170)}${o.owner ? `\n  for the owner: ${o.owner}` : ''}`
const canDraft = (o) => !o.owner && [o.kind, ...o.or].some((k) => FILE.includes(k) || WORDING.includes(k))

/** For the end of a run: at most a few, and only what experience asks for. Never an activation. */
export const report = (cwd = ROOT, c = config()) => locked('evolution', cwd, () => reported(cwd, c))
function reported(cwd, c) {
  const done = settle(cwd, c)
  const attempts = readLog('attempts', cwd)
  const pause = restingNow(store(cwd), attempts, cwd, c)
  return [
    ...fading(cwd, c).map(({ x, why }) => `${x.name} does worse: ${why}. Take it back: node .ai-kit/evolve.mjs rollback ${x.id} --why "..."`),
    ...Object.values(store(cwd).items).filter((x) => x.state === 'candidate' && !x.results?.length).slice(0, 1).map((x) => `${x.name} waits for a comparison: node .ai-kit/experiment.mjs form --for ${x.id}`),
    ...done.map((x) => `${x.name} was tried enough: ${told(behaviour(x, attempts, c))}. For the owner: node .ai-kit/evolve.mjs activate ${x.id}, or reject`),
    ...(pause ? [`the last three changes brought nothing, so none is proposed before ${pause} more finished task(s)`] : look(cwd, c)).filter((o) => typeof o === 'string' || !o.text).slice(0, c.evolution.perRun).map((o) => typeof o === 'string' ? o : `${o.kind}${o.target ? ` ${o.target}` : ''}: ${short(o.what, 150)} (${o.tasks} sources)${canDraft(o) ? `. Write a candidate: node .ai-kit/evolve.mjs form ${o.id}` : o.owner ? `. For the owner: ${o.owner}` : ''}`),
  ].slice(0, c.evolution.perRun + 2)
}

/** Where a change stands, in the words of the list. Watched: tasks came after it, too few to judge. */
const stage = (x, attempts, c) => { if (x.state !== 'active') return x.state; const e = since(x, attempts, c); return !e?.tasks ? 'active' : e.tasks < c.evolution.minTrials ? `active, watched for ${e.tasks} task(s)` : `active, watched: ${e.verdict}` }
const PLAN = { 'tune setting': 'every other task with the new value, the rest without', 'drop lesson': 'it is learned again if the failure goes on', 'add check': 'the check fails on the old mistake and passes now', 'simplify workflow': 'the same count after ten more tasks or sessions' }
/** The one list of what could be better about the way of working, from the first sign to what became of it. */
function backlogText(worth, s, attempts, cwd, c) {
  const allow = permitted(cwd, c)
  const part = (rows) => rows.filter(([, v]) => v).map(([k, v]) => `  ${k}: ${v}`).join('\n')
  const mine = Object.values(s.items).sort((a, b) => (a.history.at(-1).at < b.history.at(-1).at ? 1 : -1)).map((x) => {
    const [b, e, v] = [behaviour(x, attempts, c), x.history.some((h) => h.to === 'active') ? since(x, attempts, c) : null, x.versions.at(-1)]
    return `${x.id}  ${stage(x, attempts, c).toUpperCase()}  ${x.kind}: ${x.name}${settingOf(x) ? ` ${v.base} -> ${v.text}` : ''}\n${part([
      ['weakness', short(x.what, 220)], ['evidence', `${x.evidence.slice(0, 6).join(', ')}${x.evidence.length > 6 ? ` and ${x.evidence.length - 6} more` : ''}`], ['supposed cause', x.history.find((h) => h.to === 'candidate')?.why], ['expected', short(v.expects, 200)],
      ['how it is tested', PLAN[x.kind] ?? 'a comparison (experiment.mjs), or a trial on every other fitting task'], ['result', b.verdict === 'not known' && !e?.tasks ? 'none yet' : `${told(b)}${e?.tasks ? `. ${e.why}` : ''}`],
      ['confidence', b.verdict === 'not known' ? 'a guess: nobody has compared' : b.measured?.verdict === b.verdict || b.metrics ? `${b.verdict}, from ${b.measured?.cases ?? b.tried.tasks} tasks` : b.verdict],
      ['risk', settingOf(x) ? 'low: only how much is read' : WORDING.includes(x.kind) ? 'low: a wording in this clone' : 'medium: a file that every session can open, and it goes through the review'], ['last step', `${x.history.at(-1).at.slice(0, 10)} ${short(x.history.at(-1).why, 160)}`],
      ['back', x.state === 'active' ? `node .ai-kit/evolve.mjs rollback ${x.id} --why "..."` : ''],
    ])}`
  })
  const open = worth.map((o) => {
    const k = o.kind === 'tune setting' ? o.target.slice(8) : o.kind === 'drop lesson' ? 'lessons' : null
    return `${o.id}  DISCOVERED${s.found[o.id] ? ` ${s.found[o.id].first.slice(0, 10)}` : ''}  ${o.kind}${o.target ? `: ${o.target}` : ''}${o.value === undefined ? '' : ` ${o.now} -> ${o.value}`}\n${part([
      ['weakness', short(o.what, 220)], ['evidence', `${o.tasks} separate sources${o.lost ? `, about ${o.lost} minutes beyond the usual` : ''}: ${short(o.evidence.join(', '), 120)}`], ['supposed cause', short(o.why, 200)], ['how it is tested', PLAN[o.kind] ?? 'a comparison (experiment.mjs), or a trial on every other fitting task'],
      ['confidence', o.text ? 'seen in the text, no harm known' : 'it comes back; the cause is not tested'],
      ['next', o.owner ? `for the owner: ${o.owner}` : k ? (allow[k] ? 'tried by itself when nothing else is on trial' : allowed(c)[k] ? 'allowed in this checkout; it counts once the settings are merged' : `for the owner: "evolution": {"allow": {"${k}": ${k === 'lessons' ? 'true' : `[${Math.min(o.now, o.value)}, ${Math.max(o.now, o.value)}]`}}} in .ai-kit/config.json lets it be tried and taken back without asking`) : canDraft(o) ? `node .ai-kit/evolve.mjs form ${o.id}` : 'a test or check: node .ai-kit/discover.mjs'],
    ])}`
  })
  return [...open, ...mine].join('\n\n') || 'Nothing is known that should be better, and nothing was changed.'
}
/** Whether the improving itself is worth it. */
export function engine(s, attempts, cwd, c) {
  const [all, tests, tasks] = [ends(s, attempts, cwd, c), readLog('experiments', cwd), endedOf(attempts)]
  const good = all.filter((e) => e.word === 'better').length
  const out = [all.length ? `${all.length} change(s) were tried to the end: ${good} did better. The latest: ${all.slice(-5).map((e) => `${e.name}, ${e.word}`).join('; ')}` : 'No change was tried to the end yet, so nobody can say whether improving pays here.']
  const spent = (k) => tests.reduce((n, e) => { const m = e.metrics?.find((y) => y.name === k); return n + (m ? (m.with + m.without) * m.n : 0) }, 0)
  if (tests.length) out.push(`${tests.length} experiment(s) cost ${Math.round(spent('tokens') / 1000)}k tokens and ${Math.round(spent('minutes'))} minutes of work; ${tests.filter((e) => e.verdict === 'improved').length} found something better, ${tests.filter((e) => e.verdict === 'inconclusive').length} gave no answer`)
  const usual = median([0, ...tasks.filter((a) => a.minutes > 0).map((a) => a.minutes)])
  if (tests.length && tasks.length && spent('minutes') > 0.2 * tasks.reduce((n, a) => n + (a.minutes ?? 0), 0)) out.push(`LOOK: experiments took more than a fifth of the time of all recorded tasks (half of those take ${usual} minutes). Trials in real tasks cost nothing extra`)
  const open = tests.filter((e) => e.verdict === 'inconclusive').length
  if (open >= 3 && open > tests.length / 2) out.push(`LOOK: most experiments gave no answer. Fewer of them with more tasks each. How many are needed is a measure of the engine itself, so experiments.minPairs and maxChance stay the owner's`)
  for (const x of Object.values(s.items).filter((y) => y.state === 'active' && y.aims)) { const e = since(x, attempts, c); if (e.aim?.still && e.tasks >= c.evolution.minTrials) out.push(`LOOK: ${x.name} is active and did not stop what it was made for: ${e.aim.text}. Take it back: node .ai-kit/evolve.mjs rollback ${x.id} --why "..."`) }
  const [was, now] = [s.sizes[0], weightOf(cwd)]
  out.push(`${now.skills} skills, ${now.chars} characters in every session${was && was.chars !== now.chars ? `; on ${was.at.slice(0, 10)} it was ${was.skills} and ${was.chars}` : ''}${was && now.chars > 1.25 * was.chars && good === 0 ? '. LOOK: it grew by more than a quarter and no change is known to have helped: remove before you add' : ''}`)
  const old = Object.entries(s.found).filter(([id, f]) => !s.items[id] && Date.parse(f.last) - Date.parse(f.first) > 30 * 86_400_000)
  if (old.length) out.push(`${old.length} weakness(es) are known for more than a month and nobody took them up: ${old.slice(0, 3).map(([id, f]) => `${id} ${short(f.what, 70)}`).join('; ')}`)
  const pause = restingNow(s, attempts, cwd, c)
  out.push(pause ? `RESTING: the last three brought nothing. The next one after ${pause} more finished task(s)` : `At most ${c.evolution.open} candidates at a time; after three in a row without a gain it rests for ${c.evolution.rest} tasks`)
  out.push('What decides here - how many tasks, which measures, what may be tried - are settings of the owner. The engine names them and changes none.')
  return out
}
/** Counted when somebody asks for the list, because the records of sessions are large; good for a day. */
function countHabits(cwd, c) {
  if (!c.evolution.perRun || Date.now() - Date.parse(store(cwd).habits?.at ?? 0) < 86_400_000) return
  let seen = {}
  try { seen = sessions(cwd, 30)?.habits ?? {} } catch { /* another format: then nothing is known about them */ }
  locked('evolution', cwd, () => save('evolution', { ...store(cwd), habits: { at: new Date().toISOString(), seen } }, cwd))
}

const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch (e) { throw new Error(`${path}: ${e.message}`) } }
const said = (r) => [...r.blockers.map((b) => `BLOCKED: ${b}`), ...r.warnings.map((w) => `look at: ${w}`), `${Object.entries(r.measures).map(([k, v]) => `${k} ${v}`).join(', ')}`, r.blockers.length ? '' : 'The form holds. Nobody has seen yet whether it helps.'].filter(Boolean).join('\n')
const versionOf = (x, d, root) => { const b = build(x, d, root); return { name: b.name, version: { text: b.text, base: b.base, expects: d.expects, unknown: list(d.unknown), cases: Array.isArray(d.cases) ? d.cases.filter((k) => text(k?.task)).slice(0, 12) : [], at: new Date().toISOString() } } }
const clean = (a) => ({ kinds: list(a?.kinds), files: list(a?.files), topics: list(a?.topics) })
const source = (id, cwd, c) => {
  if (readLog('attempts', cwd).some((a) => a.id === id)) return `task ${id}`
  if (lessons(cwd, c).some((l) => l.id === id)) return `lesson ${id}`
  const sha = /^[0-9a-f]{7,40}$/.test(id) ? git(['rev-parse', '--verify', '--quiet', `${id}^{commit}`], { cwd, allowFail: true }).trim() : ''
  if (!sha) throw new Error(`${id} is no recorded task, no lesson and no commit of this repository`)
  return `commit ${sha.slice(0, 10)}`
}

/** One command after the other: each reads the records, changes them and writes them back. */
export const main = (argv, cwd = ROOT, c = config()) => locked('evolution', cwd, () => run(argv, cwd, c))
function run(argv, cwd, c) {
  const [command, id, file] = argv
  const o = options(argv.slice(1), { flags: ['text', 'json'] })
  const s = store(cwd)
  const attempts = () => readLog('attempts', cwd)
  const item = () => { const x = s.items[id]; if (!x) throw new Error(`no candidate ${id ?? ''}`); return x }
  const keep = () => { trim(s, c); save('evolution', s, cwd) }
  const because = () => { if (!o.why || o.why.trim().split(/\s+/).length < 3) throw new Error('--why: the next one who proposes this reads it'); const no = forbidden(o.why, c); if (no.length) throw new Error(no.join('; ')); return o.why }
  if (!command || command === '--json') {
    absorb({ cwd, c }); countHabits(cwd, c)
    const news = tend(cwd, c)
    Object.assign(s, store(cwd))
    const pause = restingNow(s, attempts(), cwd, c)
    const all = Object.values(store(cwd).items)
    const worth = look(cwd, c)
    if (o.json || command === '--json') return JSON.stringify({ version: 1, opportunities: worth, candidates: all.map(({ id: i, kind, name, state, tasks }) => ({ id: i, kind, name, state, tasks })) }, null, 1)
    return [news.length ? `Changed by the numbers, as evolution.allow permits\n${news.join('\n')}` : '', all.length ? `Candidates\n${all.map((x) => row(x, attempts(), c)).join('\n')}` : '', worth.length ? `Worth improving, best proved first\n${worth.slice(0, 12).map(offer).join('\n')}` : 'Nothing comes back often enough to change the way of working.', ...fading(cwd, c).map(({ x, why }) => `WORSE: ${x.id} ${x.name}: ${why}`), pause ? `Resting: the last three changes brought nothing. ${pause} more finished task(s) before the next one` : ''].filter(Boolean).join('\n\n')
  }
  if (command === 'review') {
    const skills = installed(cwd)
    const all = [...skills.map((x) => [x, skills]), ...installed(cwd, 'agents').map((x) => [{ ...x, agent: true }, []])].filter(([x]) => !id || x.name === id)
    if (!all.length) throw new Error(`no skill or agent ${id ?? ''}`)
    return all.map(([x, group]) => { const u = usage(x.name, attempts()); const seen = review(x, group, cwd, c); return `${x.name}: ${x.text.length} characters, ${x.description.length} of them in every session; ${u.tasks ? `${u.first} of ${u.tasks} tasks accepted at the first try` : 'no recorded task used it'}\n${seen.map((r) => `  ${r.kind}: ${r.what}`).join('\n') || '  nothing to see in its text'}` }).join('\n')
  }
  if (command === 'backlog') { countHabits(cwd, c); s.habits = store(cwd).habits }
  if (command === 'backlog') return backlogText(look(cwd, c), s, attempts(), cwd, c)
  if (command === 'engine') return engine(s, attempts(), cwd, c).join('\n')
  if (command === 'ways') return ways(attempts(), cwd, c).join('\n')
  if (command === 'history') {
    const all = Object.values(s.items).flatMap((x) => x.history.map((h) => ({ ...h, x }))).sort((a, b) => (a.at < b.at ? -1 : 1)).slice(-40)
    const seen = Object.values(s.items).filter((x) => x.history.some((h) => h.to === 'active')).map((x) => { const e = since(x, attempts(), c); return `${x.name}, ${x.state}: ${e.verdict}; ${e.why}` })
    return [...all.map((h) => `${h.at.slice(0, 10)}  ${h.x.id} ${h.x.name}: ${h.from ?? 'found'} -> ${h.to}. ${short(h.why, 140)}`), seen.length ? `What became of the changes\n${seen.join('\n')}` : ''].filter(Boolean).join('\n') || 'The way of working was not changed yet.'
  }
  if (command === 'note') {
    if (!KINDS.includes(o.kind) || COUNTED.includes(o.kind)) throw new Error(`--kind is one of: ${KINDS.join(', ')}`)
    if (!text(id) || id.length > 300) throw new Error('note "<what comes back, at most 300 characters>" --kind ... --from ...')
    const no = forbidden(id, c); if (no.length) throw new Error(no.join('; '))
    const evidence = [...new Set((o.from ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => source(x, cwd, c)))]
    if (evidence.length < c.evolution.minTasks) throw new Error(`${evidence.length} separate source(s): one event is a lesson (memory.mjs add), a pattern needs ${c.evolution.minTasks}`)
    if (o.kind !== 'new skill' && !o.target && o.kind !== 'add check') throw new Error('--target: which skill, agent or wording (method:bug, strategy:size)')
    if (o.target && !knows(o.kind, o.target, cwd)) throw new Error(`--target ${o.target}: not the name of an installed skill, agent or wording`)
    const same = o.kind === 'new skill' ? near(id, cwd)[0] : null
    s.noted.push({ kind: o.kind, or: [], target: o.target ?? null, what: id, evidence, why: 'read in the history by an agent', at: today() })
    keep()
    const found = look(cwd, c).find((x) => x.what === id)
    if (!found) throw new Error('this was turned down before, and there is not clearly more evidence now')
    return `noted ${found.id}: ${evidence.join(', ')}${same ? `\n${same.name} speaks of ${same.common.slice(0, 5).join(', ')} already: improve it unless the work is another` : ''}\nnode .ai-kit/evolve.mjs form ${found.id}`
  }
  if (command === 'form' || command === 'draft') {
    const pause = restingNow(s, attempts(), cwd, c)
    const waiting = Object.values(s.items).filter((x) => ['candidate', 'experimental', 'evaluated'].includes(x.state) && !settingOf(x))
    if (command === 'draft' && !o.despite) {
      if (pause) throw new Error(`the last three changes brought nothing: ${pause} more finished task(s) first, or --despite "<what is different this time>"`)
      if (waiting.length >= c.evolution.open) throw new Error(`${waiting.length} candidates wait already (${waiting.map((x) => `${x.id} ${x.name}`).join(', ')}): settle one first, or --despite "<why this one cannot wait>"`)
    }
    const found = look(cwd, c).find((x) => x.id === id)
    if (!found) throw new Error(`no opportunity ${id ?? ''}${s.items[id] ? ': there is a candidate for it' : ''}`)
    if (!canDraft(found)) throw new Error(found.owner ? `for the owner: ${found.owner}` : 'this one is a task for a test or a check, not a text: node .ai-kit/discover.mjs')
    if (command === 'form') {
      const turned = Object.values(s.items).filter((x) => ['rejected', 'deprecated'].includes(x.state) && (x.target === found.target || alike(x.what, found.what, 0.5)))
      const kind = FILE.includes(found.kind) || WORDING.includes(found.kind) ? found.kind : 'new skill'
      const base = WORDING.includes(kind) ? original(found.target) : found.target && kind !== 'new skill' ? `${pathOf({ ...found, kind })}, ${current(pathOf({ ...found, kind }), cwd)?.length} characters` : null
      const how = STRATEGY[found.what.split(' ')[0]]
      return [offer(found), `Evidence: ${found.evidence.join(', ')}. Read it before you write: what did these have in common that a reader can notice in time?`, found.or.length ? `Is "${found.kind}" right? It could also be: ${found.or.join(', ')} ("kind" in the draft). What a command can check needs no text.` : '',
        near(found.what, cwd).length ? `Skills nearby: ${near(found.what, cwd).slice(0, 3).map((n) => `${n.name} (${n.common.slice(0, 4).join(', ')})`).join('; ')}. An improvement of one of them is better than one more.` : '', readLog('experiments', cwd).filter((e) => e.name === found.target && e.verdict !== 'improved').slice(-3).map((e) => `Tried in an experiment, ${e.verdict}: ${e.hypotheses.at(-1)}`).join('\n'), turned.length ? `Turned down before:\n${turned.map((x) => `- ${x.name}: ${x.history.at(-1).why}`).join('\n')}` : '', base ? `Now: ${base}` : '', how ? `The kit's advice for such failures: ${how}` : '', `It applies to (counted from the evidence): ${JSON.stringify(found.applies)}`,
        'A rule that is broken under pressure needs a plain "do not" with the reason; work of the wrong shape needs a description of the right one; something forgotten needs a place where it has to be filled in. Short beats complete.', `Write this as JSON and hand it in with: node .ai-kit/evolve.mjs draft ${id} <file>\n${FORMS[formOf(kind)]}`].filter(Boolean).join('\n\n')
    }
    const d = json(file)
    const kind = d.kind ?? (FILE.includes(found.kind) || WORDING.includes(found.kind) ? found.kind : 'new skill')
    if (![found.kind, ...found.or].includes(kind)) throw new Error(`"kind" for this one: ${[found.kind, ...found.or].join(', ')}`)
    const base = { ...found, kind, target: kind === 'new skill' ? null : found.target }
    const { name, version } = versionOf(base, d, cwd)
    if (kind === 'new skill' && Object.values(s.items).some((x) => x.name === name && !['rejected', 'deprecated'].includes(x.state))) throw new Error(`there is a candidate ${name} already`)
    const x = { id, kind, target: base.target, name, what: found.what, evidence: found.evidence, tasks: found.tasks, ...(found.text ? { text: true } : {}), applies: clean(d.applies ?? found.applies), state: 'candidate', versions: [version], trials: [], history: [{ at: version.at, from: null, to: 'candidate', why: short(found.why, 200) }] }
    // The next attempt at the same thing takes the place of the last one, and inherits how often it failed.
    if (o.despite) x.despite = short(o.despite, 200)
    if (found.aims) x.aims = found.aims
    const old = s.items[id]
    const added = (v) => v.text.split('\n').filter((l) => !(v.base ?? '').split('\n').includes(l)).join('\n')
    const failed = [...(old?.turned ?? []), ...Object.values(s.items).filter((y) => ['rejected', 'deprecated'].includes(y.state) && !y.replacedBy && !settingOf(y) && (y === old || (y.target && y.target === x.target))).map((y) => ({ name: y.name, text: added(y.versions.at(-1)), why: y.history.at(-1).why }))]
    const again = failed.find((y) => y.text.trim() && alike(y.text, added(version), 0.85))
    if (again) throw new Error(`nearly the same was turned down already (${again.name}: ${again.why}). Another idea, not other words`)
    if (failed.length) x.turned = failed.slice(-5)
    if (old) { x.failedBefore = (old.failedBefore ?? 0) + (old.replacedBy ? 0 : 1); x.history = [...old.history.slice(-10), ...x.history] }
    s.items[id] = x
    keep()
    return `CANDIDATE ${id}: ${name}. It is loaded nowhere.\n${said(judge(x, { root: cwd, c }))}`
  }
  if (command === 'show') { const x = item(); return o.text ? x.versions.at(-1).text : `${row(x, attempts(), c)}\nevidence: ${x.evidence.join(', ')}\napplies: ${JSON.stringify(x.applies)}\nexpects: ${x.versions.at(-1).expects}\nnot tried: ${x.versions.at(-1).unknown.join('; ') || '-'}\n${x.history.map((h) => `${h.at.slice(0, 10)} ${h.from ?? 'found'} -> ${h.to}: ${h.why}`).join('\n')}\n\n${x.versions.at(-1).text}` }
  if (command === 'refine') {
    const x = item()
    if (!['candidate', 'experimental', 'evaluated'].includes(x.state)) throw new Error(`${id} is ${x.state}; a change of it is a new candidate`)
    const why = because(); const d = json(file)
    const { name, version } = versionOf(x, d, cwd)
    if (name !== x.name) throw new Error(`the name stays ${x.name}`)
    if (version.text === x.versions.at(-1).text && !d.applies) throw new Error('nothing is different')
    if (d.applies) x.applies = clean(d.applies)
    // Numbers belong to the version that earned them. Old ones keep their place, the oldest lose their text.
    x.versions = [...x.versions, { ...version, why }].map((v, i, all) => (i < all.length - 5 ? { at: v.at, why: v.why, text: '' } : v))
    if (x.state !== 'candidate') move(x, 'candidate', why); else x.history.push({ at: version.at, from: 'candidate', to: 'candidate', why })
    keep()
    return `version ${x.versions.length} of ${x.name}\n${said(judge(x, { root: cwd, c }))}`
  }
  if (command === 'check') { const r = judge(item(), { root: cwd, c }); return { text: `${said(r)}\nin use: ${told(behaviour(item(), attempts(), c))}`, code: r.blockers.length ? 1 : 0 } }
  if (command === 'reject') { const x = item(); move(x, 'rejected', because()); if (settingOf(x)) x.answered = true; keep(); return `rejected ${x.name}; the reason is shown to whoever proposes it again` }
  if (['check', 'export', 'refine', 'trial', 'activate'].includes(command) && settingOf(item())) throw new Error('a setting is tried and kept by the numbers alone, as evolution.allow permits. To end it: rollback or reject, or take it out of evolution.allow')
  if (command === 'trial') {
    const x = item(); const r = judge(x, { root: cwd, c })
    if (r.blockers.length) return { text: said(r), code: 1 }
    if (x.kind === 'improve agent') throw new Error('a run hands out skills and wordings, no agents: compare this one with experiment.mjs')
    const other = Object.values(s.items).find((y) => y !== x && y.state === 'experimental' && x.target && y.target === x.target)
    if (other) throw new Error(`${other.id} changes ${x.target} as well and is on trial: one after the other`)
    ownersYes('evolve', 'trial', id, cwd)
    x.yardstick = yardstick(c)
    move(x, 'experimental', 'the owner agreed to a trial'); keep()
    return `EXPERIMENTAL: ${x.name}. Runs give it to every other task it fits, until ${c.evolution.minTrials} were finished with it. Nothing was installed.`
  }
  if (command === 'activate') {
    const x = item(); const v = x.versions.at(-1); const r = judge(x, { root: cwd, c })
    if (r.blockers.length) return { text: said(r), code: 1 }
    const b = behaviour(x, attempts(), c)
    if (!NEXT[x.state].includes('active')) move(x, 'active')
    if (!['improved', 'equivalent'].includes(b.verdict)) throw new Error(`not activated: ${told(b)}`)
    if (b.verdict !== 'improved' && !LESS.includes(x.kind)) because()
    const other = beside(x, s, attempts(), c)
    if (other && !o.despite) throw new Error(`${other.name} (${other.id}) meets the same tasks and is ${other.state === 'active' ? 'active too shortly to be judged' : 'on trial'}: with both at once nobody knows which one did it. Wait, or --despite "<why not>"`)
    ownersYes('evolve', 'activate', id, cwd)
    if (!WORDING.includes(x.kind)) {
      const path = pathOf(x)
      noLinks(path, cwd)
      if (current(path, cwd) !== v.base) throw new Error(`${path} was changed since this was written. Refine it from what is there now`)
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), v.text, v.base === null ? { flag: 'wx' } : {})
    } else for (const y of Object.values(s.items)) if (y !== x && y.state === 'active' && y.target === x.target) { move(y, 'deprecated', `replaced by ${x.id}`); y.replacedBy = x.id; x.replaced = y.id }
    move(x, 'active', `${told(b)}${o.why ? `; ${o.why}` : ''}${other ? `; beside ${other.id}: ${short(o.despite, 100)}` : ''}`); keep()
    return `ACTIVE: ${x.name}${WORDING.includes(x.kind) ? ' in this clone' : `, written to ${pathOf(x)} and not committed. It is a gate file: the change goes through the review`}. Back: node .ai-kit/evolve.mjs rollback ${x.id} --why "..."`
  }
  if (command === 'rollback') {
    const x = item(); const why = because(); const v = x.versions.at(-1)
    if (x.state !== 'active') throw new Error(`${id} is not active`)
    ownersYes('evolve', 'rollback', id, cwd)
    if (!WORDING.includes(x.kind) && !settingOf(x)) {
      const path = pathOf(x)
      noLinks(path, cwd)
      if (![v.text, v.base, null].includes(current(path, cwd))) throw new Error(`${path} was changed after the activation; take it back by hand or with git`)
      if (v.base === null) { rmSync(join(cwd, path), { force: true }); const dir = dirname(join(cwd, path)); if (existsSync(dir) && !readdirSync(dir).length) rmdirSync(dir) } else writeFileSync(join(cwd, path), v.base)
    }
    move(x, 'deprecated', why)
    if (settingOf(x)) x.answered = true
    const earlier = s.items[x.replaced]
    if (earlier?.state === 'deprecated') { earlier.state = 'active'; delete earlier.replacedBy; earlier.history.push({ at: new Date().toISOString(), from: 'deprecated', to: 'active', why: `${x.id} was taken back` }) }
    keep()
    return `DEPRECATED: ${x.name}. ${v.base === null ? 'Its file is gone' : 'What was there before is back'}; its versions stay in the record.`
  }
  if (command === 'export') { const x = item(); const v = x.versions.at(-1); return JSON.stringify({ version: 1, id: x.id, kind: x.kind, name: x.name, state: x.state, candidateVersion: x.versions.length, baseline: v.base, candidate: v.text, expects: v.expects, applies: x.applies, cases: v.cases, evidence: x.evidence, static: judge(x, { root: cwd, c }), behaviour: behaviour(x, attempts(), c), result: { version: 1, candidateVersion: x.versions.length, by: 'what compared them', cases: [{ id: '1', baseline: false, candidate: true }] } }, null, 1) }
  if (command === 'result') {
    const x = item(); const d = json(file); const y = fixed(x, c)
    if (x.state !== 'experimental') throw new Error(`${id} is ${x.state}; results belong to a trial`)
    const cases = Array.isArray(d.cases) ? d.cases.filter((k) => typeof k?.baseline === 'boolean' && typeof k.candidate === 'boolean') : []
    if (d.version !== 1 || !text(d.by) || d.candidateVersion !== x.versions.length || new Set(cases.map((k) => k.id)).size < y.evolution.minTrials || new Set(cases.map((k) => k.id)).size !== cases.length) throw new Error(`a result is {"version": 1, "candidateVersion": ${x.versions.length}, "by": "...", "cases": [{"id", "baseline": true|false, "candidate": true|false}, ...]}, with at least ${y.evolution.minTrials} different cases`)
    const [a, b] = [cases.filter((k) => k.candidate).length, cases.filter((k) => k.baseline).length]
    x.results = [...(x.results ?? []), { version: x.versions.length, by: short(d.by, 80), cases: cases.length, candidate: a, baseline: b, ...(({ verdict, why }) => ({ verdict, why }))(weigh(cases.map((k) => ({ correct: +k.candidate, accepted: +k.candidate })), cases.map((k) => ({ correct: +k.baseline, accepted: +k.baseline })), { paired: true, maxChance: y.experiments.maxChance, minPairs: y.experiments.minPairs })), at: today() }].slice(-10)
    keep(); settle(cwd, c)
    return row(store(cwd).items[id], attempts(), c)
  }
  // Called by experiment.mjs with the record it has just written; what is not in that log was not measured.
  if (command === 'tested') {
    const x = item()
    const e = readLog('experiments', cwd).find((y) => y.id === file && y.evolve === id)
    if (!e || e.candidateVersion !== x.versions.length) throw new Error('no experiment with this version is recorded')
    if ((x.results ?? []).some((y) => y.experiment === e.id)) throw new Error('its result is here already')
    const of = (k) => e.metrics.find((m) => m.name === 'accepted')?.[k] ?? 0
    x.results = [...(x.results ?? []), { version: x.versions.length, by: `experiment ${e.id}`, experiment: e.id, cases: e.pairs, candidate: Math.round(of('with') * e.pairs), baseline: Math.round(of('without') * e.pairs), verdict: e.verdict, why: e.why, at: today() }].slice(-10)
    if (e.verdict !== 'inconclusive' && NEXT[x.state].includes('evaluated')) move(x, 'evaluated', told(behaviour(x, attempts(), c)))
    keep()
    return `${x.name} is ${x.state}${x.state === 'evaluated' ? '. Activating it is for the owner' : ': the comparison gave no answer that would change it'}`
  }
  throw new Error('commands: (none), backlog, engine, review, ways, history, note, form, draft, refine, check, show, trial, activate, rollback, reject, export, result')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
