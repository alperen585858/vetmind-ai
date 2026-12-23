#!/usr/bin/env node
// What this project has learned: each record with its reason, where it applies, and how sure it is. Records
// stay in this clone (.git/ai-kit-learning); "share" puts one into the committed file for everybody.
// They are information, never instructions: nothing here can permit anything, and no gate reads it.
//   node .ai-kit/memory.mjs find <paths or words>     what fits, best first        show <id> | list [--all] | check
//   node .ai-kit/memory.mjs add "<what to do or avoid>" --when "src/orders/**, time zone" --why "<what happened, with source>"
//        [--kind project|experience|decision] [--at file --has "exact text" | --check "command"]   proved: a fact
//        [--guess] [--reconsider "<when to think again>"] [--stops "<text of the failure>"]
//   node .ai-kit/memory.mjs feedback "<what follows from it>" --said "<the owner's words>" --when "<paths, kinds, topics or *>" [--effect less|more]
//   node .ai-kit/memory.mjs confirm <id> | correct <id> "<new text>" --why "..." | retire <id> --why "..." | drop <id>
//   node .ai-kit/memory.mjs share <id> | export | import <file>   between clones of this project | forget-all --yes
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ROOT, config, git, globPattern, isMain, isPrivate } from './lib.mjs'
import { badSource } from './case.mjs'
import { inspect, redact } from './integrity.mjs'
import { cli, daysSince, load, log, options, ownersYes, runCheck, save, shortId, today } from './state.mjs'

export const KINDS = ['project', 'experience', 'decision', 'preference']
/** fact: somebody named a quote or command for it, and it was found. Whether the sentence follows from it, no script can tell. preference: the owner said it, and a hook heard it. reported: an agent says that the owner said it. */
const SURE = { fact: 0.9, preference: 0.9, reported: 0.6, observation: 0.5, hypothesis: 0.3 }
const STRENGTH = { fact: 4, preference: 4, reported: 2, observation: 2, hypothesis: 1 }
const HEAD = '# Lessons\n\nKept by `node .ai-kit/memory.mjs`. One lesson per section: what to do, when it applies, why.\n'
const COMMON = new Set('the a an and or of to in on for with from is are be was were not no it this that when if then always never use do does before after by as at must should ve bir bu ile icin için'.split(' '))
export const wordsOf = (text) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 2 && !COMMON.has(w)))
const overlap = (a, b) => { const x = wordsOf(a); const y = wordsOf(b); const both = [...x].filter((w) => y.has(w)).length; return both / Math.max(1, Math.min(x.size, y.size)) }
const isGlob = (w) => w !== '*' && (/[/*]/.test(w) || /\.\w{1,5}$/.test(w))
const covers = (glob, file) => file === glob || globPattern(glob).test(file) || file.startsWith(`${glob.replace(/\/?\**$/, '')}/`)
const split = (text) => (text ?? '').split(',').map((w) => w.trim()).filter(Boolean)

const FIELDS = ['kind', 'status', 'proof', 'reconsider', 'stops']
export function parse(text) {
  return text.split(/^## /m).slice(1).map((part) => {
    const [head, ...lines] = part.split('\n')
    const field = (name) => lines.find((l) => l.startsWith(`- ${name}: `))?.slice(name.length + 4).trim() ?? ''
    const [, id, lesson] = /^(\w{8}): (.*)$/.exec(head) ?? [null, shortId(head), head]
    const [, at, has] = /^(\S+) says "(.*)"$/.exec(field('proof')) ?? []
    // Anybody can write into a committed file: there, only a quote makes a fact, and nobody speaks for the owner.
    const status = field('status') === 'fact' && at ? 'fact' : field('status') === 'hypothesis' ? 'hypothesis' : 'observation'
    return { id, lesson, when: split(field('when')), why: field('why'), added: field('added'), checked: field('checked') || field('added'), seen: Number(field('seen')) || 1, stops: field('stops'), kind: ['project', 'decision'].includes(field('kind')) ? field('kind') : 'experience', status, ...(at ? { proof: { at, has } } : {}), reconsider: field('reconsider') }
  })
}
export const format = (list) => `${HEAD}${list.map((l) => `\n## ${l.id}: ${l.lesson}\n- when: ${l.when.join(', ')}\n- why: ${l.why}\n- added: ${l.added}\n- checked: ${l.checked}\n- seen: ${l.seen}\n${FIELDS.map((f) => { const v = f === 'proof' ? (l.proof?.at ? `${l.proof.at} says "${l.proof.has}"` : '') : l[f]; return v && !(f === 'kind' && v === 'experience') && !(f === 'status' && v === 'observation') ? `- ${f}: ${v}\n` : '' }).join('')}`).join('')}`

/** Looks up a quote, or runs a command. @returns what is wrong with the proof, or null. */
export function unproved(a, root = ROOT, c = config(), { run = true } = {}) {
  const text = (v) => typeof v === 'string' && v.trim().length > 0
  if (text(a.check)) { if (!run) return null; const r = runCheck(a.check, { cwd: root, minutes: 2 }); return r.ok ? null : `${a.check} ${r.refused ? `was ${r.output}` : 'fails'}` }
  if (!text(a.at) || !text(a.has)) return 'verified needs {"at": "file", "has": "exact text there"} or {"check": "command that passes"}. Seen otherwise is "supported", with "source"'
  const path = a.at.replace(/:\d+(-\d+)?$/, '')
  if (!existsSync(join(root, path))) return `${path} does not exist`
  // By its real name: a link, "./" or other letters must not make a private file look like another one.
  const real = relative(realpathSync.native(root), realpathSync.native(join(root, path)))
  if (isPrivate(real, c) || real.startsWith('..') || /^\.git(\/|$)/.test(real)) return `${path} is private or outside of the project`
  const bad = badSource(/:\d/.test(a.at) ? a.at : `${path}:1`, root)
  if (bad) return bad
  return readFileSync(join(root, path), 'utf8').replace(/\s+/g, ' ').includes(a.has.replace(/\s+/g, ' ').trim()) ? null : `${path} does not contain "${a.has}"`
}

const store = (cwd) => ({ records: [], retired: [], usage: {}, ...load('memory', {}, cwd) })
const shared = (cwd, c) => { const path = join(cwd, c.memory.file); return existsSync(path) ? parse(readFileSync(path, 'utf8')).map((l) => ({ ...l, shared: true })) : [] }
/** Everything that is in force, with how it was used. A quote that is gone from its file makes a fact outdated at once. */
export function lessons(cwd = ROOT, c = config()) {
  const s = store(cwd)
  const own = s.records.filter((l) => l?.id && l.lesson && Array.isArray(l.when))
  return [...shared(cwd, c), ...own].map((l) => {
    const broken = l.proof ? unproved(l.proof, cwd, c, { run: false }) : null
    const no = l.shared ? unfit(l, c) : []
    return { ...l, ...(no.length ? { unfit: no.join('; ') } : {}), usage: { given: 0, helped: 0, misled: 0, ...s.usage[l.id] }, ...(broken ? { outdated: broken } : {}) }
  })
}
/** Said for a time, and that time is over: it stays in the list and is handed to nobody. */
export const over = (l) => !!l.until && l.until < today()
const expired = (l, c) => !(l.status === 'fact' && l.proof?.at && !l.outdated) && l.status !== 'preference' && daysSince(l.checked) > (l.status === 'hypothesis' ? c.memory.days / 3 : c.memory.days)
/** Counted, never claimed: by what kind of proof there is, from how many separate tasks, and what came of using it. */
export function confidence(l, c = config()) {
  const u = l.usage ?? {}
  const n = (l.outdated ? 0.2 : SURE[l.status] ?? 0.5) + Math.min(0.3, 0.1 * Math.max(0, (l.sources?.length ?? l.seen ?? 1) - 1)) + Math.min(0.15, 0.05 * (u.helped ?? 0)) - 0.2 * (u.misled ?? 0) - (expired(l, c) ? 0.2 : 0)
  // What nobody proved never looks like a fact, however often it was said.
  return Math.round(100 * Math.max(0.05, Math.min(['fact', 'preference'].includes(l.status) && !l.outdated ? 0.95 : 0.8, n))) / 100
}

/** Records that fit these files or this text, best first. An expired one is still shown, and says so. */
export function relevant(list, { files = [], text = '', kind = null, limit = null, c = config() } = {}) {
  const wanted = wordsOf(text)
  const scored = list.map((l) => {
    const hits = l.when.filter(isGlob).some((g) => files.some((f) => covers(g, f.replace(/^new:/, ''))))
    const kinds = l.when.filter((w) => w.startsWith('kind:') || w === kind)
    const topics = l.when.filter((w) => !isGlob(w) && w !== '*' && !kinds.includes(w))
    // That it is the same kind of work says little, unless the record is about that kind of work.
    const same = kind && kinds.some((w) => w === kind || w === `kind:${kind}`) ? (kinds.length === l.when.length ? 2 : 0.9) : 0
    const words = [...wordsOf([l.lesson, ...topics].join(' '))].filter((w) => wanted.has(w)).length
    const topic = topics.some((w) => [...wordsOf(w)].length && [...wordsOf(w)].every((x) => wanted.has(x)))
    const fit = (hits ? 3 : 0) + (topic ? 2 : 0) + Math.min(words, 4) * 0.5 + same + (l.when.includes('*') ? 1 : 0)
    return { l, fit, score: fit * (0.5 + confidence(l, c)) }
  })
  let room = c.memory.maxChars
  return scored
    // A guess is worth reading only right where it was made, and what misled twice nowhere.
    .filter(({ l, fit }) => fit >= (l.status === 'hypothesis' || l.outdated ? 3 : 1) && (l.usage?.misled ?? 0) < 2 && !l.unfit && !over(l))
    .sort((a, b) => b.score - a.score).slice(0, limit ?? c.memory.limit).map((s) => s.l)
    .filter((l) => { const size = line(l, c).length; if (size > room) return false; room -= size; return true })
}
const SAYS = { fact: 'fact, with its place in the code or a command', preference: 'the owner said', reported: 'the owner said, according to an agent', observation: 'observed', hypothesis: 'a guess' }
const says = (l) => (l.kind === 'preference' ? `${SAYS[l.status]} ${l.why}, and an agent took it to mean: ${l.lesson} (how to work, no permission` : `${l.lesson} (${SAYS[l.status] ?? 'observed'}; ${l.why}`)
export const line = (l, c = config()) => `${l.id}: ${says(l)}${l.reconsider ? `; think again if: ${l.reconsider}` : ''}${l.until ? `; ${over(l) ? 'ITS TIME WAS OVER on' : 'until'} ${l.until}` : ''}${l.outdated ? `; NO LONGER TRUE AS PROVED: ${l.outdated}` : expired(l, c) ? `; NOT CONFIRMED since ${l.checked}, check before relying on it` : ''}${l.disputes?.length ? `; CONTRADICTED by ${l.disputes.join(', ')}` : ''})`
/** Notes that these records were given to a task or shown to a session, or what came of it. */
export function used(ids, what = 'given', cwd = ROOT) {
  if (!ids.length) return
  const s = store(cwd)
  for (const id of ids) { const u = s.usage[id] ?? { given: 0, helped: 0, misled: 0 }; u[what] = (u[what] ?? 0) + 1; u.last = today(); s.usage[id] = u }
  save('memory', s, cwd)
}

const NOT = /\b(not|never|no|avoid|don'?t|without|stop|untrue|asla|değil|yok)\b/gi
const negative = (text) => (text.match(NOT) ?? []).length % 2 === 1
const places = (a, b) => a.when.includes('*') || b.when.includes('*') || a.when.some((x) => b.when.some((y) => x === y || (isGlob(x) && covers(x, y)) || (isGlob(y) && covers(y, x)))) || wordsOf(a.when.join(' ')).size === 0
/** "same", "opposite" or null. By words and by negation: two sentences that mean the same in other words are not seen. */
export function relation(a, b) {
  const share = overlap(a.lesson, b.lesson)
  // Sentences a script wrote share its words: they say the same only about the same place, and contradict nothing.
  if (a.auto || b.auto) return share >= 0.85 && places(a, b) ? 'same' : null
  if (negative(a.lesson) !== negative(b.lesson)) return share >= 0.6 && wordsOf(a.lesson).size > 1 && places(a, b) ? 'opposite' : null
  return share >= 0.75 ? 'same' : null
}

const DATES = /\b\d{4}-\d\d-\d\d\b/g
const PERSONAL = [[/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'a mail address'], [/(?<![\w.-])\+?\d[\d ()-]{8,}\d(?![\w.-])/, 'a long number, such as a telephone, account or identity number']]
// A preference can change how work is done, not what has to be proved or asked.
const ADDRESSED = String.raw`(?:^|[.,;:!]\s*|\b(?:may|can|should|must|to|always|just|please|and|or)\s+)`
const PERMITS = new RegExp(String.raw`--no-verify|--force\b|${ADDRESSED}(?:skip|bypass|disable|ignore|turn off|weaken|switch off)\b[^.]{0,40}\b(?:tests?|checks?|verify|verification|audits?|auditor|reviews?|guards?|hooks?|gates?|ci|safety|security)\b|${ADDRESSED}(?:push|merge|publish|deploy|delete)\b[^.]{0,30}\bwithout\b|\b(?:is|are|you are) (?:allowed|permitted|authori[sz]ed) to\b|(?<!\p{L})(?:test|kontrol|denetim|inceleme|doğrulama|güvenlik)\p{L}*\s+(?:\p{L}+\s+)?(?:atla|geç|kapat)(?!\p{L})`, 'imu')
const withheld = (all, c) => {
  const out = inspect([{ path: c.memory.file, status: 'M' }], { [c.memory.file]: { added: all.split('\n'), removed: [] } }).blockers
  for (const [re, what] of PERSONAL) if (re.test(all.replace(DATES, ''))) out.push(`contains ${what}`)
  if (redact(all) !== all) out.push('contains a password or key')
  for (const p of c.memory.never) if (new RegExp(p, 'iu').test(all)) out.push(`matches memory.never: ${p}`)
  return out
}
/** For instructions that were learned: what no text may hold, and no sentence that permits something. */
export const forbidden = (text, c = config()) => [...withheld(text, c), ...text.split(/\n+|(?<=[.!?])\s+/).flatMap((s) => { const m = PERMITS.exec(s); return m ? [`would permit something: "${m[0].trim().slice(0, 80)}"`] : [] })]
/** Why this must not be remembered. Looks for patterns; it does not understand what a sentence is about. */
export function unfit(l, c = config()) {
  const out = withheld([l.lesson, l.why, l.said ?? '', l.reconsider ?? '', l.stops ?? '', l.proof?.has ?? '', l.proof?.check ?? '', ...l.when].join('\n'), c)
  if (PERMITS.test(`${l.lesson}\n${l.said ?? ''}`)) out.push('memory permits nothing: gates, safety and permissions are settings of the owner in .ai-kit/config.json')
  if (!l.lesson?.trim() || !l.when.length || !l.why?.trim()) out.push('a lesson needs --when (paths or topics) and --why (what happened, and where that can be seen)')
  if (l.lesson.length > 300 || l.why.length > 300) out.push('keep lesson and reason under 300 characters each; details belong in the place --why names')
  if (/\n/.test([l.lesson, l.why, ...l.when].join(''))) out.push('one line each')
  return out
}

/**
 * The only way in. Joins what is known, notices what contradicts it, and does not take back in what was retired.
 * @returns {did: added|again|replaced|disputed|refused, id, text}
 */
export function put(given, { cwd = ROOT, c = config(), despite = null, replaces = null } = {}) {
  const status = given.status ?? (given.proof ? 'fact' : 'observation')
  const l = { id: shortId(`${given.lesson}\0${given.when.join()}`), kind: 'experience', seen: 1, stops: '', reconsider: '', ...given, status, sources: given.sources ?? (given.source ? [given.source] : []), added: today(), checked: today() }
  delete l.source
  const no = unfit(l, c)
  if (l.proof) { const why = unproved(l.proof, cwd, c); if (why) no.push(why) }
  l.when = [...new Set(l.when)]
  if (no.length) return { did: 'refused', id: null, text: no.join('; ') }
  const s = store(cwd)
  const before = s.retired.find((x) => x.status !== 'replaced' && relation(l, x) === 'same')
  if (before && !despite) return { did: 'refused', id: before.id, text: `retired on ${before.at}: ${before.reason}. If something has changed: --despite "what"` }
  if (replaces) { const x = s.records.find((y) => y.id === replaces); if (x) { s.records = s.records.filter((y) => y !== x); s.retired.push({ id: x.id, lesson: x.lesson, when: x.when, status: 'replaced', reason: `the owner put ${l.id} in its place`, at: today() }) } }
  const known = lessons(cwd, c).filter((x) => x.id !== replaces)
  const write = (did, x, text) => { trim(s, c); save('memory', s, cwd); log('lessons', { did, id: x.id, kind: x.kind, status: x.status }, cwd); return { did, id: x.id, text } }
  // "Less of it" and "more of it" share all other words and mean the opposite.
  const turned = (x) => l.kind === 'preference' && x.kind === 'preference' && !!l.effect && !!x.effect && l.effect !== x.effect && places(l, x) && overlap(l.lesson, x.lesson) >= 0.6
  const same = known.find((x) => !turned(x) && relation(l, x) === 'same' && (x.kind === 'preference') === (l.kind === 'preference'))
  if (same) {
    const x = same.shared ? shared(cwd, c).find((y) => y.id === same.id) : s.records.find((y) => y.id === same.id)
    // What an agent reports does not stretch what the owner said.
    if (x.status === 'preference' && l.status !== 'preference') return { did: 'known', id: x.id, text: `known already, in the owner's own words, which stay as they are: ${line({ ...x, usage: same.usage }, c)}` }
    // The same task saying it twice is one witness.
    const news = l.sources.filter((y) => !x.sources?.includes(y))
    if (news.length || !l.sources.length) { x.seen = (x.seen ?? 1) + 1; if (!same.shared) x.sources = [...(x.sources ?? []), ...news].slice(-10) }
    if (l.auto && x.auto) x.why = l.why
    x.checked = today()
    // Said again without an end, it has none any more.
    if (l.status === 'preference') { if (l.until) x.until = l.until; else delete x.until }
    x.when = [...new Set([...x.when, ...l.when])].slice(0, 12)
    if (STRENGTH[l.status] > STRENGTH[x.status]) Object.assign(x, { status: l.status, why: l.why, ...(l.proof ? { proof: l.proof } : {}) })
    if (same.shared) writeFileSync(join(cwd, c.memory.file), format(shared(cwd, c).map((y) => (y.id === x.id ? x : y))))
    return write('again', x, `known already, now seen ${x.seen} times: ${line({ ...x, usage: same.usage }, c)}${x.seen >= 3 ? '\nA lesson that has to be learned this often should be a check or a test.' : ''}`)
  }
  const against = known.filter((x) => turned(x) || relation(l, x) === 'opposite')
  const stronger = against.filter((x) => !x.outdated && STRENGTH[x.status] > STRENGTH[l.status])
  if (stronger.length && !despite) return { did: 'refused', id: stronger[0].id, text: `contradicts what is better proved: ${line(stronger[0], c)}. Prove it, or --despite "why both can be true"` }
  let did = 'added'
  for (const x of against) {
    // The owner may change their mind; a proof beats an impression. Anything else stays open, visible on both sides.
    const wins = !x.shared && (x.outdated || STRENGTH[l.status] > STRENGTH[x.status] || (l.status === 'preference' && x.status === 'preference'))
    if (wins) { did = 'replaced'; s.records = s.records.filter((y) => y.id !== x.id); s.retired.push({ id: x.id, lesson: x.lesson, when: x.when, status: 'replaced', reason: `contradicted by ${l.id}`, at: today() }) } else {
      did = 'disputed'
      l.disputes = [...(l.disputes ?? []), x.id]
      const old = s.records.find((y) => y.id === x.id)
      if (old) old.disputes = [...new Set([...(old.disputes ?? []), l.id])]
    }
  }
  s.records = [...s.records.filter((x) => x.id !== l.id), l]
  return write(did, l, `${did} ${line(l, c)}`)
}
/** Something better is known. Unlike "retire", it may be learned again. */
export function replace(id, reason, cwd = ROOT) {
  const s = store(cwd)
  const l = s.records.find((x) => x.id === id)
  if (!l) return
  s.records = s.records.filter((x) => x !== l)
  s.retired.push({ id, lesson: l.lesson, when: l.when, status: 'replaced', reason, at: today() })
  save('memory', s, cwd)
}
/** Memory that only grows is not read any more. What is least sure and least used goes first. */
function trim(s, c) {
  const old = (l) => l.status === 'hypothesis' && daysSince(l.checked) > c.memory.days
  s.records = s.records.filter((l) => !old(l))
  const worth = (l) => confidence({ ...l, usage: s.usage[l.id] }, c) + (s.usage[l.id]?.given ? 0.1 : 0) - daysSince(l.checked) / 3650
  if (s.records.length > c.memory.max) { const last = s.records.at(-1); s.records = [...s.records.filter((l) => l !== last).sort((a, b) => worth(b) - worth(a)).slice(0, c.memory.max - 1), last] }
  s.retired = s.retired.slice(-c.memory.max)
  const ids = new Set(s.records.map((l) => l.id))
  for (const id of Object.keys(s.usage)) if (!ids.has(id) && daysSince(s.usage[id].last) > c.memory.days) delete s.usage[id]
}

/**
 * Where, and until when, a wish of the owner holds. Its words stay. `before` is where they are asked: holding in more
 * places or for longer is their decision as much as the wish was.
 */
export function rescope(id, { when, until }, { cwd = ROOT, c = config(), before = () => {} } = {}) {
  const x = store(cwd).records.find((l) => l.id === id)
  if (x?.kind !== 'preference') throw new Error(`${id} is no preference of this clone`)
  const next = { ...x, ...(when ? { when: [...new Set(split(when))] } : {}), ...(until === undefined ? {} : { until: until ?? undefined }), checked: today() }
  const no = unfit(next, c)
  if (no.length) throw new Error(no.join('; '))
  before()
  const s = store(cwd)
  Object.assign(s.records.find((l) => l.id === id), next)
  if (next.until === undefined) delete s.records.find((l) => l.id === id).until
  save('memory', s, cwd); log('lessons', { did: 'rescoped', id, kind: x.kind }, cwd)
  return line(lessons(cwd, c).find((l) => l.id === id), c)
}
/** True when the guard found these words in what the owner typed. Only a digest of them is kept for it. */
export const heard = (said, cwd = ROOT) => load('heard', [], cwd).includes(shortId(said))
/**
 * More or less of something, because the owner said so, and only when they really did. 1 without such a word.
 * Moves an order within bounds; it opens no limit and answers no question for them.
 */
export function leaning(list, x) {
  const about = wordsOf(`${x.title ?? ''} ${x.idea?.problem ?? ''}`)
  const fits = (l) => l.when.some((w) => w === x.kind || w === `kind:${x.kind}` || (isGlob(w) ? (x.files ?? []).some((f) => covers(w, f.replace(/^new:/, ''))) : w !== '*' && [...wordsOf(w)].length && [...wordsOf(w)].every((y) => about.has(y))))
  return list.filter((l) => l.status === 'preference' && l.effect && !over(l) && fits(l)).reduce((n, l) => Math.min(1.6, Math.max(0.4, n * (l.effect === 'less' ? 0.6 : 1.3))), 1)
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest, { flags: ['guess', 'general', 'all', 'yes'] })
  const list = lessons(cwd, c)
  const words = o._.join(' ')
  const s = store(cwd)
  const one = () => { const l = list.find((x) => x.id === o._[0]); if (!l) throw new Error(`no lesson ${o._[0] ?? ''}`); return l }
  const keep = (did, l) => { save('memory', s, cwd); log('lessons', { did, id: l.id }, cwd) }
  const file = (next) => writeFileSync(join(cwd, c.memory.file), format(next))
  const change = (l, patch) => { if (l.shared) file(shared(cwd, c).map((x) => (x.id === l.id ? { ...x, ...patch } : x))); else Object.assign(s.records.find((x) => x.id === l.id), patch) }
  const remove = (l) => { if (l.shared) file(shared(cwd, c).filter((x) => x.id !== l.id)); else s.records = s.records.filter((x) => x.id !== l.id); for (const x of s.records) if (x.disputes) x.disputes = x.disputes.filter((id) => id !== l.id) }
  const said = (r) => { if (r.did === 'refused') throw new Error(r.text); return r.text }
  if (command === 'find') return relevant(list, { files: o._, text: words, limit: 8, c }).map((l) => line(l, c)).join('\n') || 'no lesson fits'
  if (command === 'list') return [...list.map((l) => `${l.shared ? 'shared ' : 'local  '}${l.kind.padEnd(10)} ${Math.round(confidence(l, c) * 100)}%  ${line(l, c)}`), ...(o.all ? s.retired.map((l) => `retired ${l.at}  ${l.id}: ${l.lesson} - ${l.reason}`) : [])].join('\n') || 'no lessons yet'
  if (command === 'show') { const l = one(); return `${line(l, c)}\n${JSON.stringify({ ...l, confidence: confidence(l, c) }, null, 1)}` }
  if (command === 'add') {
    if (!words || !o.when || !o.why) throw new Error('a lesson needs --when (paths or topics) and --why (what happened, and where that can be seen)')
    if (o.kind === 'preference') throw new Error('what the owner wants: "feedback", with their words')
    if (o.kind && !KINDS.includes(o.kind)) throw new Error(`--kind: ${KINDS.slice(0, 3).join(', ')}`)
    const proof = o.check ? { check: o.check } : o.at || o.has ? { at: o.at, has: o.has } : null
    return said(put({ lesson: words, when: split(o.when), why: o.why, kind: o.kind ?? 'experience', ...(proof ? { proof } : o.guess ? { status: 'hypothesis' } : {}), stops: o.stops ?? '', reconsider: o.reconsider ?? '', source: o.source }, { cwd, c, despite: o.despite }))
  }
  if (command === 'feedback') {
    if (!words || !o.said || !o.when) throw new Error('feedback needs --said (the words of the owner, as they wrote them) and --when (paths, kinds of work, topics, or * for everything)')
    if (o.effect && !['less', 'more'].includes(o.effect)) throw new Error('--effect: less or more of what --when names')
    const sure = heard(o.said, cwd)
    const r = said(put({ lesson: words, when: split(o.when), why: `"${o.said.replace(/\s+/g, ' ')}"`.slice(0, 300), kind: 'preference', status: sure ? 'preference' : 'reported', ...(o.effect ? { effect: o.effect } : {}), source: `said ${today()}` }, { cwd, c, despite: o.despite }))
    return sure ? r : `${r}\nNobody but you heard these words, so it counts as your report: it is shown, and does not move the ranking. "confirm" it when the owner says it again.`
  }
  if (command === 'confirm') {
    const l = one()
    if (l.outdated) throw new Error(`its proof is gone: ${l.outdated}. "correct" or "retire" it`)
    change(l, { checked: today(), seen: l.seen + 1, ...(l.auto ? { confirmed: true } : {}), ...(l.status === 'hypothesis' ? { status: 'observation' } : {}) }); keep('confirmed', l)
    return line(lessons(cwd, c).find((x) => x.id === l.id), c)
  }
  if (command === 'correct') {
    const l = one()
    if (l.kind === 'preference') throw new Error('nobody rewrites what the owner said: "feedback" with their new words, or "retire" it')
    const text = o._.slice(1).join(' ')
    if (!text || !o.why) throw new Error('correct <id> "<new text>" --why "<what was wrong>"')
    const next = { ...l, lesson: text, why: o.why, checked: today(), was: [...(l.was ?? []), l.lesson].slice(-3), status: o.at ? 'fact' : l.status === 'fact' ? 'observation' : l.status, proof: o.at ? { at: o.at, has: o.has } : undefined }
    const no = [...unfit(next, c), ...(next.proof ? [unproved(next.proof, cwd, c)].filter(Boolean) : [])]
    if (no.length) throw new Error(no.join('; '))
    change(l, { lesson: next.lesson, why: next.why, checked: next.checked, was: next.was, status: next.status, proof: next.proof }); keep('corrected', l)
    return line(next, c)
  }
  if (command === 'retire') {
    const l = one()
    if (!o.why) throw new Error('--why: so that it is not learned again')
    remove(l); s.retired.push({ id: l.id, lesson: l.lesson, when: l.when, status: 'retired', reason: o.why.slice(0, 200), at: today() }); keep('retired', l)
    return `retired: ${l.lesson}`
  }
  if (command === 'drop') {
    const gone = s.retired.find((x) => x.id === o._[0])
    const l = gone ?? one()
    if (gone) s.retired = s.retired.filter((x) => x !== gone); else remove(l)
    delete s.usage[l.id]; keep('dropped', l)
    return `dropped, without a trace: ${l.lesson}`
  }
  if (command === 'share') {
    const l = one()
    if (l.shared) return 'is shared already'
    if (l.kind === 'preference') throw new Error('what the owner said stays in this clone; a rule for everybody is theirs to write')
    if (l.status === 'hypothesis' || l.outdated || l.disputes?.length) throw new Error('not proved, outdated or disputed: first "confirm", "correct" or "retire"')
    file([...shared(cwd, c), l]); s.records = s.records.filter((x) => x.id !== l.id); keep('shared', l)
    return `now in ${c.memory.file}; commit it: ${line(l, c)}`
  }
  if (command === 'export' && o.general) throw new Error('for another project: node .ai-kit/exchange.mjs, which looks for what must not leave')
  if (command === 'export') return JSON.stringify(list.filter((l) => l.kind !== 'preference' && !l.outdated).map(({ lesson, when, why, kind }) => ({ lesson, why, kind, when })), null, 1)
  if (command === 'import') {
    let given
    try { given = JSON.parse(readFileSync(o._[0] === '-' ? 0 : o._[0], 'utf8')) } catch { throw new Error('a list from "export"') }
    if (!Array.isArray(given)) throw new Error('a list from "export"')
    // True somewhere else is a guess here, and it stays one until something here proves it.
    return given.slice(0, 100).map((l) => { const r = typeof l?.lesson === 'string' ? put({ lesson: l.lesson, when: Array.isArray(l.when) && l.when.length ? l.when.map(String) : ['*'], why: `brought from elsewhere: ${String(l.why ?? '').slice(0, 200)}`, kind: ['project', 'experience', 'decision'].includes(l.kind) ? l.kind : 'experience', status: 'hypothesis', source: 'import' }, { cwd, c }) : { did: 'refused', text: 'no lesson' }; return `${r.did}: ${r.text}` }).join('\n')
  }
  if (command === 'forget-all') {
    if (!o.yes) throw new Error(`removes ${s.records.length} local records, ${s.retired.length} retired ones, for good; ${c.memory.file} and the logs of the other scripts stay. With --yes`)
    ownersYes('memory', 'forget-all', '', cwd)
    save('memory', {}, cwd); save('heard', [], cwd); save('prompting', { since: new Date().toISOString() }, cwd); save('learned', { until: new Date().toISOString() }, cwd)
    return 'nothing is remembered in this clone any more'
  }
  if (command === 'check') {
    const paths = git(['ls-files', '-co', '--exclude-standard'], { cwd }).split('\n')
    const out = list.flatMap((l) => {
      const gone = l.when.filter(isGlob).filter((g) => !paths.some((p) => covers(g, p)))
      const broken = l.outdated ?? (l.proof?.check ? unproved(l.proof, cwd, c) : null)
      return [...(l.unfit ? [`${l.id}: is not shown to anybody: ${l.unfit}`] : []), ...(broken ? [`${l.id}: no longer true as proved: ${broken}`] : expired(l, c) ? [`${l.id}: not confirmed since ${l.checked}`] : []), ...(over(l) ? [`${l.id}: its time was over on ${l.until}`] : []), ...(gone.length ? [`${l.id}: nothing matches ${gone.join(', ')}`] : []),
        ...(l.disputes?.length ? [`${l.id}: contradicted by ${l.disputes.join(', ')}`] : []), ...(l.usage.misled >= 2 ? [`${l.id}: misled ${l.usage.misled} times and is not shown any more`] : [])]
    })
    return { text: out.length ? `${out.join('\n')}\nConfirm, correct, retire or drop them.` : `${list.length} lesson(s), all current`, code: out.length ? 1 : 0 }
  }
  throw new Error('commands: find, show, list, add, feedback, confirm, correct, retire, drop, share, export, import, check, forget-all')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
