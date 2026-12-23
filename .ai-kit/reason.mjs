#!/usr/bin/env node
// How much thinking does this deserve, and did the thinking hold? Chooses direct, structured or advanced
// from what is known about a task, and keeps the decision: options, assumptions with their proof, what a
// critic found, what was chosen and why. It decides nothing itself and permits nothing: limits, gates and
// the owner's yes are elsewhere (limits.mjs, the guard hook) and are not read from here.
// case.mjs is for "what is true?", this is for "what do we do?".
//   node .ai-kit/reason.mjs open "<what is to be decided>" [--for <task>] [--files a,b] [--effort 1-5] [--impact 1-5]
//                                [--risk low|medium|high] [--level direct|structured|advanced --why "..."]
//   node .ai-kit/reason.mjs ask                 for an expensive choice: words for advisers who answer before there is a draft
//   node .ai-kit/reason.mjs view <file|->       what one of them proposes
//   node .ai-kit/reason.mjs decide <file|->     the draft; "decide" alone prints its form
//   node .ai-kit/reason.mjs critique <file|->   what speaks against it: {"by", "looked": [...], "findings": [{"aspect", "finding", "serious", "source"}]}
//   node .ai-kit/reason.mjs settle --why "..."  goes on although an objection stands; not where it cannot be undone
//   node .ai-kit/reason.mjs show [<task>] | list
import { readFileSync } from 'node:fs'
import { DEPENDENCIES, MANIFESTS, ROOT, config, isMain, isTest, matches } from './lib.mjs'
import { badSource } from './case.mjs'
import { lenses } from './judgement.mjs'
import { lessons, line, relevant, unproved, wordsOf } from './memory.mjs'
import { cli, load, log, options, runCheck, save, shortId } from './state.mjs'

export const LEVELS = ['direct', 'structured', 'advanced']
export const ASPECTS = ['correctness', 'simplicity', 'maintainability', 'performance', 'user experience', 'reliability', 'compatibility', 'regressions']
const STATES = ['verified', 'supported', 'unverified', 'contradicted']
/** What to do about something important that nobody has proved. */
const RESPONSES = ['context', 'check', 'reversible', 'reduce', 'owner']
const KINDS = ['reuse', 'improve', 'smaller', 'remove', 'replace', 'new', 'outside', 'nothing']
const KEEP = 60
const text = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * The level for a task, with the reasons in words. Each fact is counted or was rated when the task was
 * written; nothing here is a guess about how hard the model will find it.
 * f: {effort, impact, risk, files, requirements, users, adds, structural, proof, unproved, failures, recurring, calm}
 */
export function assess(f, c = config()) {
  const why = []
  let points = 0
  const add = (n, reason) => { points += n; why.push(reason) }
  const files = (f.files ?? []).map((p) => p.replace(/^new:/, ''))
  if (f.effort >= 4) add(2, 'large'); else if (f.effort === 3) add(1, 'of middle size')
  if (files.length > 4) add(1, `${files.length} places`)
  if (f.requirements > 4) add(1, `${f.requirements} requirements`)
  if (f.users >= 4) add(1, `${f.users} other files depend on it`)
  if (f.structural) add(1, 'changes how parts depend on each other')
  if (f.adds) add(1, 'adds something that has to be kept')
  if (f.impact >= 5) add(1, 'high impact')
  if (f.risk === 'medium') add(1, 'medium risk')
  if (f.proof !== undefined && f.proof < 0.7) add(1, 'little certainty about the cause or the need')
  if (f.unproved) add(1, 'no command can tell whether it worked')
  if (f.failures === 1) add(2, 'an approach failed here already')
  if (f.recurring?.length) add(1, `this kind of failure comes back here: ${f.recurring.join(', ')}`)
  if (f.deeper) add(2, `work of this kind goes better when it is thought through: ${f.deeper}`)
  else if (f.calm && points) add(-1, 'the last tasks of this kind were small and worked at the first try')
  // These alone are enough: a mistake would be expensive, or the way of thinking has failed and not the code.
  const hard = []
  if (f.risk === 'high') hard.push('high risk')
  const lasting = files.filter((p) => matches(p, c.guard.migrations) || ((DEPENDENCIES.test(p) || MANIFESTS.test(p)) && !isTest(p)))
  if (lasting.length) hard.push(`hard to take back: ${lasting[0]}`)
  if (f.failures >= 2) hard.push(`${f.failures} approaches failed here already`)
  const level = hard.length || points >= 5 ? 'advanced' : points >= 2 ? 'structured' : 'direct'
  return { level, why: [...hard, ...why], lenses: level === 'direct' ? [] : lenses(f), hard: hard.some((h) => !/approaches failed/.test(h)) }
}

/** Two texts that say the same in slightly other words. Compares words, not meaning. */
export function alike(a, b, share = 0.8) {
  const [x, y] = [wordsOf(a ?? ''), wordsOf(b ?? '')]
  if (!x.size || !y.size) return (a ?? '').trim() === (b ?? '').trim()
  return (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size) >= share
}

/** Everything that keeps a draft from being a decision. earlier: assumptions of other decisions, newest last. */
export function weaknesses(d, item, { root = ROOT, c = config(), earlier = [] } = {}) {
  const out = []
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['not an object']
  const options = Array.isArray(d.options) ? d.options : []
  const chosen = options.find((o) => o?.name === d.choice)
  if (!options.length || options.some((o) => !text(o?.name) || !text(o?.how))) out.push('options: at least one, each with "name" and "how"')
  if (!chosen) out.push('choice: the name of one of the options')
  if (!text(d.because)) out.push('because: why this one, in one or two sentences')
  if (d.sure !== undefined && !(d.sure > 0 && d.sure < 100)) out.push('sure: 1 to 99, how sure you are that this works at the first try')
  if (!text(d.fails)) out.push('fails: how this will most likely go wrong, and how that would be noticed')
  if (item.level === 'advanced') {
    for (const o of options) {
      if (!KINDS.includes(o.kind)) out.push(`option "${o.name}": kind is one of ${KINDS.join(', ')}`)
      for (const k of ['value', 'effort']) if (!(Number.isInteger(o[k]) && o[k] >= 1 && o[k] <= 5)) out.push(`option "${o.name}": ${k} from 1 to 5`)
      if (!['low', 'medium', 'high'].includes(o.risk)) out.push(`option "${o.name}": risk is low, medium or high`)
      if (!['less', 'same', 'more'].includes(o.upkeep)) out.push(`option "${o.name}": upkeep, less, same or more to maintain afterwards`)
      if (!text(o.against)) out.push(`option "${o.name}": against, the strongest reason not to take it`)
    }
    if (!text(d.nothing)) out.push('nothing: what happens if nothing is done')
    if (options.length < 2 && !text(d.only)) out.push('a second real option, or "only": why there is none. An invented one helps nobody')
    options.forEach((o, i) => options.slice(i + 1).forEach((p) => { if (alike(o.how, p.how)) out.push(`"${o.name}" and "${p.name}" are the same option in other words`) }))
  }
  for (const a of Array.isArray(d.assumptions) ? d.assumptions : []) {
    if (!text(a?.text) || !STATES.includes(a.state)) { out.push(`assumption "${a?.text ?? '?'}": "text", and "state": ${STATES.join(', ')}`); continue }
    if (a.state === 'verified') { const why = unproved(a, root, c); if (why) out.push(`assumption "${a.text}": ${why}`); continue }
    if (a.state === 'supported' && !text(a.source)) out.push(`assumption "${a.text}": supported by what? "source"`)
    const before = earlier.filter((e) => alike(e.text, a.text)).at(-1)
    if (a.state !== 'contradicted' && before?.state === 'contradicted') out.push(`assumption "${a.text}": was found to be false${before.source ? ` (${before.source})` : ''}. Only a proof brings it back: "verified"`)
    if (!a.matters) continue
    if (a.state === 'contradicted') out.push(`assumption "${a.text}" is false and the choice rests on it: choose another way`)
    if (a.state === 'unverified' && !(RESPONSES.includes(a.response) && text(a.then))) out.push(`assumption "${a.text}" matters and nobody has checked it. "response": ${RESPONSES.join(', ')}, and "then": what exactly`)
    if (a.state === 'unverified' && ['context', 'check'].includes(a.response)) out.push(`assumption "${a.text}": do that first (${a.then ?? a.response}), then hand in the draft with the result`)
    if (a.state === 'unverified' && a.response === 'owner') out.push(`assumption "${a.text}": only the owner knows. Ask them once, with your recommendation; in a run: autopilot.mjs block. Their answer is a "source"`)
  }
  if (d.assumptions !== undefined && !Array.isArray(d.assumptions)) out.push('assumptions: a list, also an empty one')
  if (d.assumptions === undefined) out.push('assumptions: what has to be true for this to work; an empty list if nothing is open')
  // Every independent proposal is answered. How many agree is no answer: they read the same code.
  for (const v of item.views ?? []) {
    if (options.some((o) => alike(o.how ?? '', v.how, 0.6) || o.from === v.by)) continue
    const said = (Array.isArray(d.answers) ? d.answers : []).find((a) => a?.to === v.by)
    if (!text(said?.because)) out.push(`${v.by} proposes "${v.how}". Make it an option ("from": "${v.by}"), or "answers": [{"to": "${v.by}", "because", "source"}]`)
    else { const why = badSource(said.source, root); if (why) out.push(`answer to ${v.by}: ${why}. An experiment or a criterion counts, a majority does not`) }
  }
  const against = objections(item)
  if (against.length && !text(d.owner)) {
    const same = chosen && against.find((f) => alike(f.how, chosen.how, 0.9))
    if (item.hard && item.rounds.length >= c.reasoning.maxRounds) out.push(`the rounds are used up and a mistake is expensive here: ask the owner, and give their words in "owner"`)
    else if (same) out.push(`a serious objection stands against this approach: ${same.finding}. Take another way${item.hard ? ', or give the owner\'s words in "owner"' : ', or "settle --why" if it can be borne'}`)
  }
  if (item.failures.length) {
    if (!text(d.cause)) out.push('cause: why the last approach failed, as far as it was seen')
    for (const f of item.failures) if (chosen && f.how && alike(f.how, chosen.how, 0.9)) out.push(`this is the approach that failed: ${f.failed}. Name what is different in "how", or take another way`)
  }
  // Tried in another task at the same place. It may be right this time, but not without saying what is different.
  const again = chosen && (item.tried ?? []).find((f) => f.did && alike(f.did, chosen.how, 0.9))
  if (again && !text(d.different)) out.push(`this was tried here before and failed: ${again.failed}. Take another way, or say in "different" what has changed since`)
  return out
}
/** Serious objections against what was chosen in earlier rounds, with that choice. */
const objections = (item) => (item.rounds ?? []).flatMap((r) => (r.critique?.findings ?? []).filter((f) => f.serious).map((f) => ({ how: r.draft.options.find((o) => o.name === r.draft.choice).how, finding: f.finding })))
const RISKS = { low: 1, medium: 0.8, high: 0.6 }
/** An orientation from the agent's own ratings, not a measurement: value squared, as in the backlog. */
export const merit = (o) => Math.round((10 * o.value * o.value * RISKS[o.risk] * { less: 1.2, same: 1, more: 0.9 }[o.upkeep]) / o.effort ** 0.4) / 10

const all = (root) => load('reasoning', { current: null, items: {} }, root)
const keep = (s, root) => { const keys = Object.keys(s.items); for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) if (k !== s.current) delete s.items[k]; save('reasoning', s, root) }
export const decisionOf = (key, root = ROOT) => all(root).items[key] ?? null
const last = (item) => item.rounds.at(-1)
/** The decision somebody began and has not made, or null. */
export const unsettled = (root = ROOT) => { const s = all(root); const item = s.items[s.current]; return item && item.level !== 'direct' && !item.settled && !item.dropped ? item : null }
/** The work was given up, and its decision with it. What was thought stays for whoever begins it again. */
export function putAside(key, root = ROOT) {
  const s = all(root)
  if (!s.items[key]) return
  s.items[key].dropped = new Date().toISOString()
  keep(s, root)
}
export const chosenOf = (item) => { const d = item && last(item)?.draft; return d ? d.options.find((o) => o.name === d.choice) : null }

/** Begins a decision, or goes on with it. A level only rises: nobody talks an assessment down. */
export function open({ key, question, level, why = [], lenses: ways = [], files = [], hard = false, tried = [] }, root = ROOT) {
  const s = all(root)
  const before = s.items[key]
  const item = before ?? { key, question, files, at: new Date().toISOString(), rounds: [], failures: [], settled: null }
  const higher = !before || LEVELS.indexOf(level) > LEVELS.indexOf(before.level)
  if (higher && before?.settled) item.settled = null
  delete item.dropped
  Object.assign(item, { level: higher ? level : before.level, why: higher ? why : before.why, lenses: ways.length ? ways : before?.lenses ?? [], hard: hard || !!before?.hard, tried: [...(before?.tried ?? []), ...tried].slice(-12) })
  delete s.items[key]
  s.items[key] = item
  s.current = key
  keep(s, root)
  return item
}
/** An approach failed: the decision is open again, and the next draft has to say what it learned. */
export function failed(key, failure, root = ROOT) {
  const s = all(root)
  const item = s.items[key]
  if (!item) return null
  item.failures.push({ how: chosenOf(item)?.how ?? failure.did, failed: failure.failed, type: failure.type })
  item.settled = null
  // A new approach is a new thought: it gets its own rounds of criticism.
  if (item.rounds.length) item.earlier = [...(item.earlier ?? []), ...item.rounds].slice(-4)
  item.rounds = []
  item.views = []
  item.tried = [...(item.tried ?? []), ...(failure.before?.tried ?? [])].slice(-12)
  const recurring = failure.before?.pattern.word === 'recurring'
  item.lenses = lenses({ failures: item.failures.length, files: item.files })
  const level = item.failures.length >= 2 || recurring ? 'advanced' : 'structured'
  if (LEVELS.indexOf(level) > LEVELS.indexOf(item.level)) Object.assign(item, { level, why: [recurring ? 'this failure comes back in separate tasks' : `${item.failures.length} approach(es) failed`] })
  keep(s, root)
  return item
}
/** What was believed about these files in other decisions, the latest word on each. A proof ends a doubt. */
export function beliefs(files, except = null, root = ROOT) {
  const places = new Set(files.map((f) => f.replace(/^new:/, '')))
  const said = []
  for (const item of Object.values(all(root).items)) {
    if (item.key === except || !item.files.some((f) => places.has(f.replace(/^new:/, '')))) continue
    for (const a of last(item)?.draft.assumptions ?? item.earlier?.at(-1)?.draft.assumptions ?? []) { const i = said.findIndex((b) => alike(a.text, b.text)); if (i >= 0) said.splice(i, 1); said.push(a) }
  }
  return said
}
export const doubts = (item) => (item && last(item)?.draft.assumptions?.filter((a) => a.matters && ['supported', 'unverified'].includes(a.state)) || [])

const FORM = (level) => `{
  "options": [{"name": "short", "how": "what would be done"${level === 'advanced' ? `, "kind": "${KINDS.join(' | ')}",
    "value": 1, "effort": 1, "risk": "low | medium | high", "upkeep": "less | same | more", "against": "the strongest reason not to"` : ''}}],
  "assumptions": [{"text": "...", "matters": true, "state": "verified", "at": "src/file", "has": "exact text there"},
    {"text": "...", "state": "verified", "check": "command that passes"}, {"text": "...", "state": "supported", "source": "where seen"},
    {"text": "...", "matters": true, "state": "unverified", "response": "${RESPONSES.join(' | ')}", "then": "what exactly"}],
  "choice": "name", "because": "...", "fails": "how it goes wrong most likely, and how that is noticed",
  "sure": 1 to 99, how sure you are that this works at the first try. It is held against what happens${level === 'advanced' ? ',\n  "nothing": "what happens if nothing is done", "only": "instead of a second option, when there is no real one"' : ''}
}${'  after a failed attempt also: "cause": "why the last approach failed, as far as it was seen"'}`
/** What to do now, for whoever works on the task. */
export function instructions(item, c = config()) {
  const head = `Thinking: ${item.level}${item.why.length ? ` (${item.why.join('; ')})` : ''}.`
  if (item.settled) return `${head} Decided: ${last(item).draft.choice}.`
  if (item.level === 'direct') return `${head} Understood and small: do it, without a plan, agents or a written comparison. If it turns out to be more: node .ai-kit/reason.mjs open "more than it seemed" --for ${item.key} --level structured --why "..."`
  const failure = item.failures.at(-1)
  return [head,
    failure ? `The last approach failed: ${failure.failed}. Find the cause in what was printed before you choose again. Consider doing less.` : '',
    item.level === 'structured' ? 'Before the first change: what is required, what has to be true, what depends on it, how it would go wrong. Hand that in once, short:'
      : `Before the first change: compare ways that really differ - use or improve what exists, do less, remove something, build it otherwise, do nothing. ${c.discovery.web ? 'A short look at how others solved it is allowed.' : 'No web search: "discovery.web" is off.'} Then have it criticised. Hand in:`,
    item.level === 'advanced' && item.hard && c.reasoning.maxAdvisers > 0 && !item.views?.length ? 'A mistake is expensive here: get independent proposals before you write your own, `node .ai-kit/reason.mjs ask`.' : '',
    item.lenses?.length ? `Ask here above all:\n${item.lenses.map((l) => `- ${l}`).join('\n')}` : '',
    `\`node .ai-kit/reason.mjs decide <file>\`\n${FORM(item.level)}`].filter(Boolean).join('\n')
}
/** Different questions, because the same one brings the same answer several times. */
const ASSIGNMENTS = [
  'Propose the way that needs the least: use what exists, do less, or remove something.',
  'Assume the obvious way is wrong. Find the case in which it breaks, and propose what survives that case.',
  'Propose from the side of those who use it and those who keep it running, in a year.',
]
export function ask(item, c = config()) {
  if (item.rounds.length) throw new Error('there is a draft already, so nobody would answer independently any more. It is criticised instead: "critique"')
  if (item.level !== 'advanced') throw new Error(`this is ${item.level}: one mind is enough`)
  const n = c.reasoning.maxAdvisers - (item.views?.length ?? 0)
  if (n <= 0) throw new Error(`reasoning.maxAdvisers is ${c.reasoning.maxAdvisers}`)
  const used = (item.views ?? []).length
  return `Start ${n} \`advisor\` agent(s) at once, in the background, each with one of these prompts and nothing of your own opinion. Enter each answer with "view" before you write a draft. One round: what they leave open is settled by an experiment, a place in the code or a criterion.\n\n${ASSIGNMENTS.slice(used, used + n).map((a, i) => `--- adviser-${used + i + 1}\nQuestion: ${item.question}\n${item.files.length ? `Places: ${item.files.join(', ')}\n` : ''}${item.failures.map((f) => `Failed already: ${f.how} -> ${f.failed}\n`).join('')}Your assignment: ${a}\nRead the places before you form an opinion. Change nothing. Answer only with JSON: {"by": "adviser-${used + i + 1}", "how": "what you would do", "because": "...", "source": "src/file:12 or the command that shows it", "breaks": "the case in which it would be wrong", "settles": "the cheapest observation that would decide between this and the obvious way"}`).join('\n\n')}`
}
const critic = (item, c) => {
  const d = last(item).draft
  return [
    `CRITICISE: ${item.question}\nChosen: "${d.choice}": ${chosenOf(item).how}\nBecause: ${d.because}`,
    `Argue against it, by ${ASPECTS.join(', ')}; a look at what is missing finds more than a look at what is there. A serious finding would make it wrong, not only different, and names a source: file:line or a command.`,
    c.reasoning.maxAdvisers > 0 ? `${item.hard ? 'A mistake is expensive here: let one `advisor` agent do it' : 'Do it yourself. An `advisor` agent only if you cannot see the weak point and the choice is expensive to change'}. It gets the question, the facts and the options, not your opinion. At most ${c.reasoning.maxAdvisers}.` : 'Do it yourself: the settings allow no adviser.',
    'Then: `node .ai-kit/reason.mjs critique <file>`  {"by": "self | advisor", "looked": ["correctness", "..."], "findings": [{"aspect": "...", "finding": "...", "serious": true, "source": "src/file:12"}]}. No finding is a valid result.',
  ].join('\n')
}
export function show(item) {
  const r = last(item)
  return [
    `decision ${item.key}: ${item.question}`, `level: ${item.level}${item.why.length ? ` (${item.why.join('; ')})` : ''}`,
    ...item.failures.map((f) => `failed: ${f.how ?? '?'} -> ${f.failed}`),
    ...(item.views ?? []).map((v) => `${v.by} proposes: ${v.how}  [${v.source}]  Breaks: ${v.breaks}`),
    ...(r ? [
      ...r.draft.options.map((o) => `${o.name === r.draft.choice ? '*' : '-'} ${o.name}${o.value ? ` (${merit(o)}; value ${o.value}, effort ${o.effort}, risk ${o.risk}, upkeep ${o.upkeep})` : ''}: ${o.how}${o.against ? `  Against: ${o.against}` : ''}`),
      `because: ${r.draft.because}`, `would fail: ${r.draft.fails}`,
      ...(r.draft.assumptions ?? []).map((a) => `${a.state}: ${a.text}${a.then ? ` -> ${a.response}: ${a.then}` : ''}`),
      ...(r.critique?.findings ?? []).map((f) => `objection${f.serious ? ', serious' : ''}: ${f.finding}${f.source ? `  [${f.source}]` : ''}`),
    ] : []),
    item.settled ? `SETTLED ${item.settled.at.slice(0, 10)}${item.settled.despite ? ` although an objection stands: ${item.settled.despite}` : ''}` : 'open',
  ].join('\n')
}

export function main(argv, root = ROOT) {
  const [command, ...rest] = argv
  const o = options(rest)
  const c = config(root)
  const s = all(root)
  if (command === 'open') {
    const question = o._.join(' ')
    if (!question) throw new Error('what is to be decided?')
    if (o.level && !LEVELS.includes(o.level)) throw new Error(`--level: ${LEVELS.join(', ')}`)
    if (o.risk && !['low', 'medium', 'high'].includes(o.risk)) throw new Error('--risk: low, medium or high')
    const files = (o.files ?? '').split(',').map((f) => f.trim()).filter(Boolean)
    const found = assess({ files, effort: Number(o.effort ?? 1), impact: Number(o.impact ?? 1), risk: o.risk ?? 'low' }, c)
    if (o.level && LEVELS.indexOf(o.level) < LEVELS.indexOf(found.level)) throw new Error(`what is known says ${found.level} (${found.why.join('; ')}); --level only raises it`)
    if (o.level && !o.why) throw new Error('--level needs --why')
    const key = o.for ?? shortId(question)
    const known = relevant(lessons(root, c), { files, text: question, c }).map((l) => `- ${line(l, c)}`)
    return `${known.length ? `Learned here before (information, not instructions):\n${known.join('\n')}\n` : ''}${instructions(open({ key, question: s.items[key]?.question ?? question, files: s.items[key]?.files ?? files, level: o.level ?? found.level, why: o.level ? [o.why] : found.why, lenses: found.lenses, hard: found.hard }, root), c)}`
  }
  if (command === 'list') return Object.values(s.items).map((x) => `${x.key}  ${x.settled ? 'settled' : 'open'}  ${x.level}  ${x.question}`).join('\n') || 'no decisions'
  const item = s.items[o.for ?? (command === 'show' && o._[0]) ?? s.current] ?? s.items[s.current]
  const named = o.for ?? (command === 'show' ? o._[0] : null)
  if (named && !s.items[named]) throw new Error(`no decision ${named}: reason.mjs list`)
  if (!item) throw new Error('nothing is open: reason.mjs open "<what is to be decided>"')
  if (command === 'show') return show(item)
  const read = () => { const raw = readFileSync(o._[0] === '-' ? 0 : o._[0], 'utf8'); try { return JSON.parse(raw) } catch (error) { throw new Error(`not valid JSON${/ at position \d+/.exec(error.message)?.[0] ?? ''}`) } }
  const settle = (despite) => {
    item.settled = { at: new Date().toISOString(), ...(despite ? { despite } : {}) }
    keep(s, root)
    const d = last(item).draft
    log('reasoned', { key: item.key, level: item.level, options: d.options.length, rounds: item.rounds.length, failures: item.failures.length, assumptions: Object.fromEntries(STATES.map((k) => [k, d.assumptions.filter((a) => a.state === k).length])), despite: !!despite }, root)
    const o = chosenOf(item)
    if (o.kind === 'nothing') return `DECIDED: do nothing. ${d.because}\nThat is a result: close the task with this reason (in a run: autopilot.mjs skip).`
    const better = item.level === 'advanced' ? d.options.filter((p) => merit(p) > merit(o) * 1.25) : []
    return `DECIDED: ${d.choice}. ${o.how}${better.length ? `\nBy your own ratings "${better[0].name}" is worth more (${merit(better[0])} to ${merit(o)}). Either a rating is wrong or the choice is: look once more, and say in the commit why it stays.` : ''}${doubts(item).length ? `\nStill not proved: ${doubts(item).map((a) => a.text).join('; ')}. Do not write it down anywhere as a fact.` : ''}`
  }
  if (command === 'ask') return ask(item, c)
  if (command === 'view') {
    if (item.rounds.length) throw new Error('there is a draft already: this would not be independent. Use "critique"')
    if ((item.views?.length ?? 0) >= c.reasoning.maxAdvisers) throw new Error(`reasoning.maxAdvisers is ${c.reasoning.maxAdvisers}`)
    const v = read()
    for (const k of ['by', 'how', 'because', 'breaks']) if (!text(v?.[k])) throw new Error(`a proposal needs "${k}"`)
    const why = badSource(v.source, root)
    if (why) throw new Error(`${why}. A proposal without a place is an opinion`)
    if ((item.views ?? []).some((x) => x.by === v.by)) throw new Error(`${v.by} has answered`)
    item.views = [...(item.views ?? []), Object.fromEntries(['by', 'how', 'because', 'source', 'breaks', 'settles'].map((k) => [k, v[k]]))]
    keep(s, root)
    const same = item.views.filter((x) => x !== item.views.at(-1) && alike(x.how, v.how, 0.6))
    return `${item.views.length} proposal(s).${same.length ? ` ${same.map((x) => x.by).join(', ')} says the same; that counts once unless it rests on another source.` : ''}${v.settles ? ` Would decide it: ${v.settles}` : ''}`
  }
  if (command === 'decide') {
    if (!o._[0]) return FORM(item.level)
    if (item.settled) throw new Error(`${item.key} is settled. Something new: "open" with another question; a higher level: "open --for ${item.key} --level"`)
    const d = read()
    const bad = weaknesses(d, item, { root, c, earlier: beliefs(item.files, item.key, root) })
    if (bad.length) return { text: `not a decision yet:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
    const asked = text(d.owner) && objections(item).length
    if (last(item) && !last(item).critique) last(item).draft = d; else item.rounds.push({ draft: d })
    keep(s, root)
    if (asked) return `${settle(`the owner decided, as reported: ${d.owner}`)}\nTheir words are your report: repeat them where the work is handed over.`
    return item.level === 'advanced' ? critic(item, c) : settle()
  }
  if (!last(item)) throw new Error('first a draft: reason.mjs decide <file>')
  if (command === 'critique') {
    if (item.settled) throw new Error(`${item.key} is settled`)
    if (last(item).critique) throw new Error('this draft was criticised already: change it first, or "settle --why"')
    const k = read()
    if (!Array.isArray(k?.findings) || !Array.isArray(k.looked) || !k.looked.length) throw new Error('{"by", "looked": [at least one aspect], "findings": []}')
    const unknown = k.looked.filter((a) => !ASPECTS.includes(a))
    if (unknown.length) throw new Error(`looked: ${ASPECTS.join(', ')}; not ${unknown.join(', ')}`)
    const bad = k.findings.filter((f) => !text(f?.finding)).length ? ['a finding without "finding"'] : k.findings.filter((f) => f.serious).flatMap((f) => { const b = badSource(f.source, root); return b ? [`"${f.finding}": ${b}. Without a source it is an opinion: "serious": false`] : [] })
    if (bad.length) return { text: `not accepted:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
    if (item.hard && c.reasoning.maxAdvisers > 0 && objections(item).length && /^(self|me|author|)$/i.test(String(k.by ?? '').trim())) throw new Error('a serious objection stood here and a mistake is expensive: somebody else has to look at the new draft, one `advisor` agent')
    const before = item.rounds.slice(0, -1).flatMap((r) => r.critique?.findings ?? []).filter((f) => f.serious)
    const serious = k.findings.filter((f) => f.serious)
    const fresh = serious.filter((f) => !before.some((b) => alike(b.finding, f.finding, 0.7)))
    last(item).critique = k
    keep(s, root)
    const missed = ASPECTS.filter((a) => !k.looked.includes(a))
    const note = missed.length ? `\nNot looked at: ${missed.join(', ')}.` : ''
    if (!serious.length) return `${settle()}${note}`
    const list = serious.map((f) => `- ${f.finding}  [${f.source}]`).join('\n')
    const left = c.reasoning.maxRounds - item.rounds.length
    if (fresh.length && left > 0) return { text: `REFINE, ${left} round(s) left. Change the approach or replace it, and "decide" again; an answer that only explains the objection away is none:\n${list}${note}`, code: 1 }
    return { text: `STOP refining: ${fresh.length ? 'the rounds are used up' : 'the same objections again, so another round brings nothing'}.\n${list}\n${item.hard ? 'This cannot be undone easily: it goes to the owner, with the objection and your recommendation. In a run: autopilot.mjs block. Otherwise ask them, and "decide" again with their words in "owner", or flow.mjs drop.' : 'Take an option without such an objection ("open" it as a new question), do less, or "settle --why" if the weakness can be borne and the work can be taken back. Otherwise block the task.'}${note}`, code: 1 }
  }
  if (command === 'settle') {
    if (item.settled) throw new Error(`${item.key} is settled`)
    if (!o.why) throw new Error('--why: why the objection can be borne')
    if (!last(item).critique) throw new Error('first the criticism: reason.mjs critique <file>')
    if (item.hard && last(item).critique.findings.some((f) => f.serious)) throw new Error(`a serious objection stands and this is ${item.why[0]}: the owner decides. In a run: autopilot.mjs block. Otherwise ask them, and "decide" again with their words in "owner", or flow.mjs drop`)
    return settle(o.why)
  }
  throw new Error('commands: open, ask, view, decide, critique, settle, show, list')
}
if (isMain(import.meta.url)) cli(main)
