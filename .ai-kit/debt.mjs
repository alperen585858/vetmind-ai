#!/usr/bin/env node
// What the owner has to say again and again, why, and whether that gets less after something was changed. It reads
// the messages of a person in the session records Claude Code keeps on this machine, shows them only here, and keeps
// numbers and digests, no text. What is to last goes into memory.mjs, what is kept and not followed to evolve.mjs.
// Nothing becomes a rule by being repeated: that takes the owner's yes. And no number of repetitions loosens a
// check, a question or a limit.
//   node .ai-kit/debt.mjs                          what was said again, why, and what would end it
//   node .ai-kit/debt.mjs show <id>                every time it was said
//   node .ai-kit/debt.mjs approve <id> --as "<the sentence to keep>" --when "<paths, kind:..., topics or *>" [--until <day>] [--replaces <record>]
//   node .ai-kit/debt.mjs decline <id> --why "..."     not proposed again before it was said twice as often
//   node .ai-kit/debt.mjs scope <record> [--when "..."] [--until <day>|none]    where, and how long, a preference holds
//   node .ai-kit/debt.mjs join <id> <id>           the same in other words, which a script does not see
//   node .ai-kit/debt.mjs effect                   before and after each preference
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chance } from './compare.mjs'
import { redact } from './integrity.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { forbidden, lessons, over, put, rescope } from './memory.mjs'
import { SAME, against, directs, gist, kindOf, lasting, likeness, loosening, messages, sentences } from './prompts.mjs'
import { cli, daysSince, load, locked, options, ownersYes, save, shortId, today } from './state.mjs'

const short = (t, n = 160) => { const s = redact(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const wordsIn = (t) => t.split(/\s+/).filter(Boolean).length
const dayOf = (at) => at.slice(0, 10)
/** Something that must not be written down is not shown either; a personal number in it would be on a page. */
/** People type a password as a sentence, which no pattern for keys finds. Rather one sentence too many. */
const SPOKEN = /(?<!\p{L})(?:pass(?:word|wd|phrase|code)?|pin|token|secret|api[ -]?key|parola|şifre|sifre|anahtar)\p{L}*(?!\p{L}).{0,20}?(?:\s|[:=])(?=\S*\d)(?=\S*[\p{L}!-/])\S{6,}|(?<!\p{L})(?:pin|şifre|sifre|parola|password)\p{L}*(?:\s+code)?\W{1,3}(?:is\s+)?\d{4,}|(?<!\p{L})pass(?:code)?\W+\d{4,}|(?<!\p{L})(?:password|passphrase|passcode|parola\p{L}*|şifre\p{L}*)(?!\p{L})[^.]{0,40}?(?:\sis\s|[:=])\s*\S{6,}|\S*\d\S*\s+(?:as|is)\s+(?:the|my|our)\s+(?:password|passphrase|passcode|pin|token)/iu
const withheld = (t, c) => SPOKEN.test(t) || forbidden(t, c).some((w) => !w.startsWith('would permit'))
const store = (cwd) => ({ units: {}, declined: [], joined: [], told: [], failing: [], ...load('prompting', {}, cwd) })

/* ---------- What was said again ---------- */

/** Every sentence that could be an instruction, with where it was said. */
const parts = (list) => list.flatMap((m) => { const brief = wordsIn(m.text) > 60; return sentences(m.text).filter((s) => { const n = wordsIn(s); return n >= 2 && n <= 40 && (!brief || directs(s)) }).map((s) => ({ key: shortId(`${m.id}\0${s}`), text: s, gist: gist(s), m })).filter((p) => [...p.gist.words.values()].reduce((a, b) => a + b, 0) >= 2) })
/** Sentences that say the same, compared with the first of each group, so that a chain of small steps does not join two things. */
export function group(list, joined = []) {
  const all = []
  const by = new Map()
  for (const p of parts(list).slice(-6000)) {
    const near = new Set([...p.gist.words.keys()].flatMap((w) => by.get(w) ?? []))
    let [best, top] = [null, SAME - 1e-9]
    for (const g of near) { const v = likeness(p.gist, g.first.gist); if (v > top) [best, top] = [g, v] }
    if (!best) { best = { first: p, said: [] }; all.push(best); for (const w of p.gist.words.keys()) by.set(w, [...(by.get(w) ?? []), best]) }
    if (!best.said.some((x) => x.m === p.m)) best.said.push(p)
  }
  for (const [a, b] of joined) {
    const [x, y] = [a, b].map((k) => all.find((g) => g.said.some((p) => p.key === k)))
    if (!x || !y || x === y) continue
    x.said = [...x.said, ...y.said.filter((p) => !x.said.some((q) => q.m === p.m))].sort((p, q) => (p.m.at < q.m.at ? -1 : 1))
    all.splice(all.indexOf(y), 1)
  }
  return all.map((g) => ({ id: g.first.key, said: g.said, times: g.said.length, units: new Set(g.said.map((p) => unitOf(p.m))).size }))
}
/** A session on one day. One that stays open for weeks is not one piece of work. */
const unitOf = (m) => `${m.session.slice(0, 8)} ${dayOf(m.at)}`
/** Often enough, and not only within one conversation. */
const ripe = (g, c) => g.times >= c.prompting.times && g.units >= 2
/** How long it was meant for: the newest word decides, and a pasted sentence is nobody's promise. */
function meant(g) {
  const last = g.said.at(-1)
  if (g.said.filter((p) => lasting(p.text) === 'temporary').length > g.times / 2 || lasting(last.text) === 'temporary') return 'temporary'
  return g.said.some((p) => !p.m.pasted && lasting(p.text) === 'explicit') ? 'explicit' : 'inferred'
}
/** Where it was said to matter: one folder if the work after it stayed there, everywhere if not, null if nobody knows. */
function placeOf(g) {
  const worked = g.said.map((p) => [...new Set(p.m.files.map((f) => f.split('/').slice(0, -1).slice(0, 2).join('/')).filter(Boolean))]).filter((l) => l.length)
  if (worked.length < 3) return null
  const one = worked[0].find((d) => worked.every((l) => l.every((x) => x === d)))
  return one ? `${one}/**` : new Set(worked.flat()).size > 1 ? '*' : null
}

/* ---------- Why it had to be said again ---------- */

const quoteOf = (r) => /^"(.*)"/.exec(r.why ?? '')?.[1] ?? ''
const fits = (g, r) => [r.lesson, quoteOf(r)].filter(Boolean).some((t) => likeness(g, gist(t)) >= SAME)
/** What every session is told anyway: [{text, file}]. */
function rules(cwd) {
  const dir = join(cwd, '.claude/rules')
  const files = ['CLAUDE.md', ...(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => `.claude/rules/${f}`) : [])]
  return files.filter((f) => existsSync(join(cwd, f))).flatMap((f) => sentences(readFileSync(join(cwd, f), 'utf8')).filter(directs).map((text) => ({ text, file: f, gist: gist(text) })))
}
/** The day on which a sentence came into its file. null when git does not know it: then it is too new to have failed. */
const writtenOn = (r, cwd) => git(['log', '--format=%cI', `-S${r.text.slice(0, 80)}`, '--', r.file], { cwd, allowFail: true }).trim().split('\n').at(-1) || null

/** @returns {word, why, next, record?, later?}. word: settled, limit, temporary, unheard, ignored, unwritten. */
function causeOf(g, x) {
  const text = g.said.at(-1).text
  const after = (day) => g.said.filter((p) => dayOf(p.m.at) > day.slice(0, 10))
  if (g.said.some((p) => loosening(p.text))) return { word: 'limit', why: 'it asks for fewer questions, checks or limits, and repeating it changes none', next: 'it stays yours: a setting in .ai-kit/config.json, or a yes each time' }
  const record = x.wishes.find((r) => g.said.some((p) => fits(p.gist, r)))
  if (record) {
    const later = after(record.added)
    if (!later.length) return { word: 'settled', why: `kept as ${record.id} since ${record.added}, and not said again since`, record: record.id, next: '' }
    if (!record.usage.shown && !record.usage.given) return { word: 'unheard', record: record.id, later: later.length, why: `kept as ${record.id}, and no session was ever shown it: it holds only for ${record.when.join(', ')}`, next: `node .ai-kit/debt.mjs scope ${record.id} --when "<where it was missing, or *>"` }
    return { word: 'ignored', record: record.id, later: later.length, why: `kept as ${record.id}, shown, and said again ${plural(later.length, 'time')} since`, next: 'a sentence does not do it: a check, or the skill that does this work (evolve.mjs)' }
  }
  const rule = x.rules.find((r) => g.said.some((p) => likeness(p.gist, r.gist) >= SAME))
  const day = rule && writtenOn(rule, x.cwd)
  if (rule) {
    const later = day ? after(day) : []
    if (!later.length) return { word: 'settled', why: `written in ${rule.file}${day ? ` since ${day.slice(0, 10)}, and not said again since` : ', not committed yet'}`, next: '' }
    return { word: 'ignored', rule: rule.file, later: later.length, why: `written in ${rule.file}, which every session reads, and said again ${plural(later.length, 'time')} since`, next: 'a check instead of the sentence, or fewer sentences around it' }
  }
  if (meant(g) === 'temporary') return { word: 'temporary', why: 'it was said for a time, each time anew', next: `node .ai-kit/debt.mjs approve ${g.id} --as "${short(text, 200)}" --when "*" --until <day>` }
  // "Update the version to 1.3" comes back because it is a task, not because a rule is missing.
  const numbers = new Set(g.said.map((p) => (p.text.match(/\d+(?:\.\d+)*/g) ?? []).join(' ')))
  if (numbers.size > 1 && lasting(text) !== 'explicit') return { word: 'routine', why: 'the same task with other numbers: work that comes back, and no way of working that is missing', next: 'if its steps are always the same: a script or a skill for it (evolve.mjs)' }
  const at = placeOf(g)
  return { word: 'unwritten', why: 'nobody wrote it down, so every session starts without it', at, next: `node .ai-kit/debt.mjs approve ${g.id} --as "${short(text, 200)}" --when "${at ?? '<where it holds>'}"` }
}

/* ---------- Counting ---------- */

const KINDS = ['correction', 'forgotten', 'evidence', 'quality', 'continue', 'complexity', 'objective']
/** What the numbers of one kind point to. Each is a proposal to the owner; nothing here does it. */
const ADVICE = {
  correction: () => 'something was understood differently: let larger tasks begin with what "done" means (flow.mjs begin, plan-work)',
  forgotten: () => 'what was said before is in no record: /remember it once',
  evidence: () => 'a line in CLAUDE.md that "done" names the command which showed it; checks in .ai-kit/config.json give that by themselves',
  quality: () => 'write once what good means here, as criteria that somebody else can judge (the skill optimize)',
  continue: (n) => (n.error > n.stopped + n.question ? 'most stops came from an error of the service; nothing here can prevent those' : n.question > n.stopped ? 'most came after a question of the agent; which questions are asked is yours to set' : 'it stopped before the work was finished: /improve with a duration goes on by itself, within the limits you agree to once'),
  complexity: () => 'say what is not wanted as part of the task; the skill weigh-options compares with the simplest way',
  objective: (n, c) => (c.discovery.goals.length ? 'the aims in discovery.goals do not say it, or the first lines of README.md and CLAUDE.md do not' : 'no aim is written down: discovery.goals in .ai-kit/config.json, and the first lines of README.md'),
}
/**
 * Numbers of each session and day, for as long as the kit remembers; the records of the sessions themselves are
 * deleted by the app after some weeks. hits: how often something was said that a preference already holds.
 */
function countUp(list, repeated, wishes) {
  const units = {}
  for (const m of list) {
    const u = units[unitOf(m)] ??= { n: 0, words: 0, again: 0, answers: 0, kinds: {}, hits: Object.fromEntries(wishes.map((r) => [r.id, 0])) }
    const kind = kindOf(m.text)
    u.n++; u.words += wordsIn(m.text)
    if (KINDS.includes(kind)) u.kinds[kind] = (u.kinds[kind] ?? 0) + 1
    else if (m.before === 'question' && wordsIn(m.text) <= 12) u.answers++
    if (KINDS.includes(kind) || repeated.has(m.id)) u.again++
    const said = sentences(m.text).map(gist)
    for (const r of wishes) if (said.some((g) => fits(g, r))) u.hits[r.id]++
  }
  return units
}
/** The lower end of a share seen in few cases (Wilson, nine in ten). It was noticed because it was frequent just then. */
const low = (k, n) => { const z = 1.28; const p = k / n; return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n) }
/** Whether something was said less often since a preference was kept: by days of sessions, the day itself left out. */
export function effectOf(r, units, c = config()) {
  const known = Object.entries(units).filter(([, u]) => u.hits?.[r.id] !== undefined).map(([k, u]) => ({ day: k.slice(-10), hit: u.hits[r.id] ? 1 : 0 }))
  const [was, now] = [known.filter((u) => u.day < r.added), known.filter((u) => u.day > r.added && !(r.until && u.day > r.until))]
  const rate = (l) => l.reduce((n, u) => n + u.hit, 0) / Math.max(1, l.length)
  const said = (l) => l.filter((u) => u.hit).length
  const out = { before: { units: was.length, hit: said(was) }, after: { units: now.length, hit: said(now) }, word: 'too early', prevented: null }
  const min = c.experiments.minPairs
  if (!was.some((u) => u.hit)) return { ...out, word: 'not measurable', why: 'it was not said before in what is still on record' }
  if (was.length < min || now.length < min) return { ...out, why: `${was.length} session days before and ${now.length} after; it takes ${min} of each` }
  const by = chance(was.map((u) => u.hit), now.map((u) => u.hit), false)
  if (by > c.experiments.maxChance) return { ...out, word: 'no clear difference', chance: by }
  if (rate(now) > rate(was)) return { ...out, word: 'more', chance: by }
  return { ...out, word: 'fewer', chance: by, prevented: Math.max(0, Math.floor(low(said(was), was.length) * now.length) - said(now)) }
}

/**
 * Everything at once. keep: also writes the numbers down; a page only looks. The text of what was said is in the
 * answer and in no file.
 */
export function scan(cwd = ROOT, c = config(), { keep = true, list = null, now = Date.now() } = {}) {
  if (!c.prompting.read) return null
  const s = store(cwd)
  const all = list ?? messages(cwd, { days: c.prompting.days, since: s.since, now })
  const known = lessons(cwd, c).filter((l) => l.kind === 'preference' && !l.unfit)
  const wishes = known.filter((l) => l.status === 'preference')
  const groups = group(all, s.joined).filter((g) => ripe(g, c))
  const x = { wishes: wishes.filter((l) => !over(l)), rules: groups.length ? rules(cwd) : [], cwd }
  const themes = groups.map((g) => {
    const text = g.said.at(-1).text
    const no = s.declined.find((d) => g.said.some((p) => d.keys.includes(p.key)))
    const hidden = g.said.some((p) => withheld(p.text, c))
    return { id: g.id, text: hidden ? null : short(text), times: g.times, units: g.units, first: dayOf(g.said[0].m.at), last: dayOf(g.said.at(-1).m.at), meant: meant(g), pasted: g.said.every((p) => p.m.pasted), kind: kindOf(text), ...causeOf(g, x), ...(hidden ? { next: '' } : {}), ...(no && g.times < 2 * no.times ? { declined: no.why } : {}), said: g.said }
  }).sort((a, b) => b.times - a.times)
  const repeated = new Set(themes.flatMap((t) => t.said.slice(1).map((p) => p.m.id)))
  const units = { ...s.units, ...countUp(all, repeated, wishes) }
  // What is no longer in the session records keeps its last count.
  const kept = Object.fromEntries(Object.entries(units).sort((a, b) => (a[0].slice(-10) < b[0].slice(-10) ? 1 : -1)).slice(0, 500))
  const kinds = KINDS.map((k) => {
    const of = all.filter((m) => kindOf(m.text) === k)
    const n = { error: 0, question: 0, stopped: 0 }
    for (const m of of) if (m.before) n[m.before]++
    return { kind: k, times: of.length, units: new Set(of.map(unitOf)).size, ends: n, advice: of.length >= c.prompting.times ? ADVICE[k](n, c) : null }
  }).filter((k) => k.times)
  const effects = wishes.map((r) => ({ id: r.id, lesson: r.lesson, when: r.when, added: r.added, checked: r.checked, until: r.until ?? null, over: over(r), old: daysSince(r.checked) > c.memory.days, ...effectOf(r, kept, c) }))
  const result = { days: c.prompting.days, messages: all.length, units: new Set(all.map(unitOf)).size, again: all.filter((m) => repeated.has(m.id) || KINDS.includes(kindOf(m.text))).length, answers: all.filter((m) => m.before === 'question' && !KINDS.includes(kindOf(m.text)) && wordsIn(m.text) <= 12).length, themes, kinds, effects, conflicts: conflicts(themes, x.wishes), trend: trend(kept, now) }
  if (keep) locked('prompting', cwd, () => {
    const t = store(cwd)
    // Counted by whoever scanned last; decisions made in the meantime stay.
    save('prompting', { ...t, at: new Date(now).toISOString(), units: kept, declined: t.declined.map((d) => { const g = themes.find((y) => y.said.some((p) => d.keys.includes(p.key))); return g ? { ...d, keys: g.said.map((p) => p.key) } : d }), failing: themes.filter((y) => y.word === 'ignored' && y.text).map((y) => ({ id: y.id, record: y.record ?? null, rule: y.rule ?? null, times: y.later, kind: y.kind })) }, cwd)
  })
  return result
}
/** The share of messages that repeated or corrected something, in the last thirty days and the thirty before. */
export function trend(units, now = Date.now()) {
  const of = (from, to) => { const l = Object.entries(units).filter(([k]) => { const d = daysSince(k.slice(-10), now); return d >= from && d < to }).map(([, u]) => u); const n = l.reduce((a, u) => a + u.n, 0); return { messages: n, again: l.reduce((a, u) => a + u.again, 0), words: l.reduce((a, u) => a + u.words, 0) } }
  return { now: of(0, 30), before: of(30, 60) }
}
/** Two wishes that cannot both be followed. Which one holds, nobody guesses. */
export function conflicts(themes, wishes) {
  const all = [...wishes.map((r) => ({ id: r.id, text: r.lesson, at: r.added, when: r.when })), ...themes.filter((t) => t.text && t.word !== 'limit' && !t.record).map((t) => ({ id: t.id, text: t.text, at: t.last, when: ['*'] }))]
  return all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => {
    const axis = meet(a.when, b.when) && against(a.text, b.text)
    if (!axis) return []
    const [old, young] = a.at <= b.at ? [a, b] : [b, a]
    return [{ axis, older: old, newer: young, say: old.at === young.at ? 'both the same day: each needs its own place (--when)' : 'the newer one may be a change of mind, or each has its own place' }]
  }))
}
const meet = (a, b) => a.includes('*') || b.includes('*') || a.some((x) => b.includes(x))

/* ---------- Saying it ---------- */

export const open = (r) => r.themes.filter((t) => !t.declined && !['settled', 'limit'].includes(t.word))
/**
 * At a session's start and at the end of a task: that there is something to decide, once for each. No text of it.
 * hours: not looked again so soon, because many long sessions take seconds to read.
 */
export function news(cwd = ROOT, c = config(), { hours = 0 } = {}) {
  if (Date.now() - Date.parse(store(cwd).at ?? 0) < hours * 3_600_000) return []
  const r = scan(cwd, c)
  if (!r) return []
  return locked('prompting', cwd, () => {
    const s = store(cwd)
    const fresh = open(r).filter((t) => t.text && t.said.every((p) => !s.told.includes(p.key)))
    if (!fresh.length) return []
    save('prompting', { ...s, told: [...s.told, ...fresh.flatMap((t) => t.said.map((p) => p.key))].slice(-1000) }, cwd)
    return [`the owner had to say ${plural(fresh.length, 'thing')} again and again. Show them and ask once what is to stay: node .ai-kit/debt.mjs`]
  })
}
const MEANT = { explicit: 'said to last', temporary: 'said for a time', inferred: 'nobody said for how long' }
const told = (e) => (e.word === 'fewer' ? `said on ${e.before.hit} of ${e.before.units} session days before and ${e.after.hit} of ${e.after.units} since; at least about ${e.prevented} days fewer than at the old rate` : e.why ?? `${e.word}: ${e.before.hit} of ${e.before.units} session days before, ${e.after.hit} of ${e.after.units} since`)
const share = (t) => (t.messages ? `${t.again} of ${t.messages}` : 'none on record')
function report(r) {
  if (!r.messages) return `Nobody wrote anything in the session records of the last ${r.days} days that can be read here.`
  const row = (t) => `${t.id}  ${t.times} times on ${plural(t.units, 'session day')}, ${MEANT[t.meant]}${t.pasted ? ', always in pasted text' : ''}\n  "${t.text ?? '(not shown: it holds something that must not be written down)'}"\n  why: ${t.why}${t.next ? `\n  next: ${t.next}` : ''}`
  const part = (name, rows) => (rows.length ? `${name}\n${rows.join('\n')}` : '')
  const limits = r.themes.filter((t) => t.word === 'limit')
  return [
    `${plural(r.messages, 'message')} on ${plural(r.units, 'session day')} in ${r.days} days; ${r.again} repeated or corrected something, ${r.answers} only answered a question. Last 30 days: ${share(r.trend.now)}; the 30 before: ${share(r.trend.before)}`,
    part('Said again and again', open(r).slice(0, 12).map(row)),
    part('Kinds of correction', r.kinds.map((k) => `${k.kind}: ${k.times}${k.kind === 'continue' ? ` (after a stop ${k.ends.stopped}, a question ${k.ends.question}, an error ${k.ends.error})` : ''}${k.advice ? `\n  ${k.advice}` : ''}`)),
    part('Contradictions, for the owner', r.conflicts.map((x) => `${x.older.id} "${short(x.older.text, 80)}" and ${x.newer.id} "${short(x.newer.text, 80)}": ${x.say}`)),
    part('Yours to decide, however often it is said', limits.map((t) => `${t.id}  ${t.times} times: "${t.text ?? '(not shown)'}"; ${t.next}`)),
    part('Preferences in force', r.effects.map((e) => `${e.id}  ${e.lesson} (${e.when.join(', ')}${e.until ? `, until ${e.until}` : ''})${e.over ? '. ITS TIME IS OVER, it is not handed out any more' : e.old ? '. Not confirmed for long: does it still hold? memory.mjs confirm or retire' : ''}\n  ${told(e)}`)),
    'Sentences are compared by words, a short list of meanings and negation. Two that mean the same in other words: join <id> <id>.',
  ].filter(Boolean).join('\n\n')
}
const day = (t) => { if (!/^\d{4}-\d\d-\d\d$/.test(t) || Number.isNaN(Date.parse(t)) || t < today()) throw new Error('--until: a day that is still to come, such as 2030-01-31'); return t }

export function main(argv, cwd = ROOT, c = config()) {
  const [command, id, second] = argv
  const o = options(argv.slice(1))
  if (command === 'scope') {
    if (!id || (!o.when && !o.until)) throw new Error('scope <record> --when "<paths, kind:..., topics or *>" and/or --until <day>|none')
    const until = o.until === undefined ? undefined : o.until === 'none' ? null : day(o.until)
    return rescope(id, { when: o.when, until }, { cwd, c, before: () => ownersYes('debt', 'scope', id, cwd) })
  }
  const r = scan(cwd, c)
  if (!r) return 'prompting.read is off in .ai-kit/config.json: no session record is read'
  if (!command) return report(r)
  if (command === 'effect') return r.effects.map((e) => `${e.id}  ${e.lesson}\n  ${e.word}: ${told(e)}`).join('\n') || 'no preference is in force'
  const find = (key) => { const t = r.themes.find((y) => y.id === key); if (!t) throw new Error(`nothing that was repeated has the id ${key ?? ''}`); return t }
  const t = find(id)
  if (command === 'show') return t.text === null ? 'it holds something that must not be written down' : t.said.map((p) => `${p.m.at.slice(0, 16).replace('T', ' ')}  ${p.m.pasted ? 'pasted' : 'typed '}  ${short(p.text, 300)}`).join('\n')
  if (command === 'join') {
    const u = find(second)
    if (t === u) throw new Error('that is one already')
    locked('prompting', cwd, () => { const s = store(cwd); save('prompting', { ...s, joined: [...s.joined, [t.id, u.id]].slice(-200) }, cwd) })
    return `counted as one from now on: "${short(t.text ?? '', 80)}" and "${short(u.text ?? '', 80)}"`
  }
  if (command === 'decline') {
    if (!o.why?.trim()) throw new Error('--why: it is shown when it comes back')
    const no = forbidden(o.why, c)
    if (no.length) throw new Error(no.join('; '))
    locked('prompting', cwd, () => { const s = store(cwd); save('prompting', { ...s, declined: [...s.declined, { keys: t.said.map((p) => p.key), times: t.times, why: short(o.why, 200), at: today() }].slice(-200) }, cwd) })
    return `not proposed again before it was said ${2 * t.times} times`
  }
  if (command === 'approve') {
    const text = o.as?.replace(/\s+/g, ' ').trim()
    if (!text || !o.when) throw new Error('approve <id> --as "<the sentence to keep>" --when "<paths, kind:..., topics or * for everything>": the owner says yes to exactly this')
    if (t.word === 'limit' || loosening(text)) throw new Error('it asks for fewer questions, checks or limits. No preference does that, however often it was said: the settings in .ai-kit/config.json are the owner\'s')
    if (t.record && !o.replaces) throw new Error(`kept already as ${t.record}: ${t.next || 'nothing to do'}`)
    if (!t.said.some((p) => likeness(p.gist, gist(text)) >= SAME)) throw new Error('--as says something else than what was repeated. Keep to their words, or it is a new wish: memory.mjs feedback')
    const until = o.until === undefined ? null : day(o.until)
    if (t.meant === 'temporary' && !until) throw new Error('it was said for a time, so it needs --until <day>')
    const when = o.when.split(',').map((w) => w.trim()).filter(Boolean)
    const live = lessons(cwd, c).filter((l) => l.kind === 'preference' && !over(l))
    if (o.replaces && !live.some((l) => l.id === o.replaces)) throw new Error(`no preference ${o.replaces} is in force`)
    const clash = live.find((l) => l.id !== o.replaces && meet(l.when, when) && against(l.lesson, text))
    if (clash) throw new Error(`contradicts ${clash.id}: ${clash.lesson}. Either --replaces ${clash.id}, or another --when for one of them`)
    ownersYes('debt', 'approve', id, cwd)
    const said = t.said.findLast((p) => likeness(p.gist, gist(text)) >= SAME).text
    const done = put({ lesson: text, when, why: `"${short(said, 280)}"`, kind: 'preference', status: 'preference', repeated: t.times, ...(until ? { until } : {}), source: `approved ${today()}` }, { cwd, c, replaces: o.replaces })
    if (done.did === 'refused') throw new Error(done.text)
    scan(cwd, c)
    return `${done.text}\nWhether it is said less often from now on: node .ai-kit/debt.mjs effect`
  }
  throw new Error('commands: (none), show, approve, decline, scope, join, effect')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
