// The opportunities somebody thought of, as far as a script can judge them: are the quotes true, is the
// missing thing really missing, is it new, what is it worth. Used by discover.mjs.
// They lie in .git/ai-kit-learning with every answer the owner gave, so nothing is suggested twice.
import { config, isCode, isPrivate, isTest, globPattern, matches } from './lib.mjs'
import { isLivingDoc } from './docs.mjs'
import { wordsOf } from './memory.mjs'
import { load, shortId } from './state.mjs'

/** side: perspective. adds: more code to keep forever, so it has to prove that it is missing and that less would not do. */
export const TYPES = {
  'new feature': { side: 'product', adds: true },
  'missing functionality': { side: 'product', adds: true },
  'incomplete workflow': { side: 'product' },
  'user experience': { side: 'experience' },
  accessibility: { side: 'experience' },
  innovation: { side: 'innovation', adds: true },
  automation: { side: 'innovation', adds: true },
  architecture: { side: 'architecture' },
  maintainability: { side: 'architecture' },
  performance: { side: 'performance' },
  reliability: { side: 'reliability' },
  bug: { side: 'reliability' },
  simplification: { side: 'simplification' },
}
export const FACTORS = ['value', 'impact', 'innovation', 'technical', 'effort']
export const RISK = { none: 0, low: 0, medium: 1, high: 2 }
const KIT = ['.ai-kit/**', '.claude/**']
const flat = (text) => text.replace(/\s+/g, ' ').trim()

/** Where a quote stands in a file: its line, or 0. */
export function locate(repo, path, quote) {
  const wanted = flat(quote)
  return repo.text(path).split('\n').findIndex((l) => flat(l).includes(wanted)) + 1
}
const alternatives = (text) => text.split('|').map((w) => w.trim().toLowerCase()).filter(Boolean)
/** The first place that has what is said to be missing, or null. Documents may wish for it; code counts. */
function present(repo, { absent, in: glob = '**' }, c) {
  const words = alternatives(absent)
  const files = repo.paths.filter((p) => isCode(p, c) && !isTest(p, c) && !isPrivate(p, c) && !matches(p, KIT) && globPattern(glob).test(p))
  for (const path of files) {
    const lines = repo.text(path).toLowerCase().split('\n')
    const i = lines.findIndex((l) => words.some((w) => l.includes(w)))
    if (i >= 0) return { files, at: `${path}:${i + 1}` }
  }
  return { files, at: null }
}
/** What is no longer, or never was, as the entry says. */
export function untrue(x, repo, c = config()) {
  const out = []
  for (const e of x.evidence ?? []) {
    if (e.absent) {
      if (alternatives(e.absent).some((w) => w.length < 3)) { out.push(`"${e.absent}" is too short to search for`); continue }
      const { files, at } = present(repo, e, c)
      if (!files.length) out.push(`"${e.in}" matches no code, so nothing was searched for "${e.absent}"`)
      else if (at) out.push(`"${e.absent}" is said to be missing and stands in ${at}`)
      continue
    }
    const path = e.at?.replace(/:\d+$/, '')
    if (!path || !repo.paths.includes(path) || isPrivate(path, c)) out.push(`${e.at ?? 'evidence without "at"'}: no such file, or a private one`)
    else if (!locate(repo, path, e.has ?? '')) out.push(`${path} does not contain "${e.has}"`)
  }
  if (x.goal && !c.discovery.goals.some((g) => flat(g).includes(flat(x.goal))) && !repo.paths.some((p) => isLivingDoc(p, c) && !matches(p, KIT) && locate(repo, p, x.goal))) out.push(`goal: no document and no "discovery.goals" says "${x.goal}"`)
  return out
}

/**
 * What an idea rests on. supported: the project itself shows the need. original: a new combination of what
 * is there, so nobody asked for it. speculative: a bet, which names what has to be true and the cheapest test.
 */
export const BASES = ['supported', 'original', 'speculative']
const placesOf = (x) => new Set((x.evidence ?? []).filter((e) => e?.at).map((e) => e.at.replace(/:\d+$/, '')))
export const basisOf = (x) => x.basis ?? (TYPES[x.type]?.adds && (x.evidence ?? []).length < 2 ? 'speculative' : 'supported')
// Nobody in this repository has counted users. Whoever says what they want has to show where they said it.
const DEMAND = /\b(users|customers|people|clients|everyone|the market|competitors)\b[^.]{0,40}\b(want|ask for|asked for|demand|expect|request|love|complain|prefer|need)\b|\b(market (research|demand)|studies show|high demand|\d+ ?% of)\b/i
const SAID = { title: 100, who: 250, problem: 700, solution: 900, instead: 400, inspiredBy: 250, goal: 200 }
const text = (v) => typeof v === 'string' && v.trim().length > 0
/** Everything that keeps an entry off the list. The sentences are for whoever has to correct it. */
export function refusals(x, repo, c = config()) {
  const out = []
  if (!x || typeof x !== 'object' || Array.isArray(x)) return ['not an object']
  const type = Object.hasOwn(TYPES, x.type) ? TYPES[x.type] : null
  if (!type) out.push(`type must be one of: ${Object.keys(TYPES).join(', ')}`)
  for (const [name, max] of Object.entries(SAID)) {
    const needed = ['title', 'who', 'problem', 'solution'].includes(name) || (name === 'instead' && type?.adds)
    if (needed && !text(x[name])) out.push(name === 'instead' ? 'instead: which smaller change, or removing what, would nearly do, and why it does not' : name === 'who' ? 'who: who notices this, and when' : `${name} is missing`)
    else if (x[name] !== undefined && (!text(x[name]) || x[name].length > max)) out.push(`${name}: a text of at most ${max} characters`)
  }
  for (const f of FACTORS) if (!Number.isInteger(x[f]) || x[f] < 1 || x[f] > 5) out.push(`${f}: a whole number from 1 to 5`)
  if (x.basis !== undefined && !BASES.includes(x.basis)) out.push(`basis: ${BASES.join(', ')}`)
  if (basisOf(x) === 'speculative' && !(Array.isArray(x.assumes) && x.assumes.length && x.assumes.every(text) && text(x.test))) out.push('a speculative entry needs "assumes": [what has to be true], and "test": the cheapest way to find out')
  if (x.basis === 'original' && placesOf(x).size < 2) out.push('an original entry combines what exists: quote the parts it connects, from two files')
  const claim = DEMAND.exec([x.title, x.who, x.problem, x.solution].filter(text).join('. '))
  if (claim && basisOf(x) !== 'speculative' && !x.goal && !(x.evidence ?? []).some((e) => e?.at && /\.(md|txt|csv|json|ya?ml)(:\d+)?$/.test(e.at))) out.push(`"${claim[0]}": who said so? Quote the document, issue or feedback, name the "goal", or call the entry speculative`)
  if (!['low', 'medium', 'high'].includes(x.risk)) out.push('risk: low, medium or high')
  for (const name of ['evidence', 'files', 'requirements', 'criteria']) if (!Array.isArray(x[name]) || !x[name].length) out.push(`${name}: a list with at least one entry`)
  for (const name of ['requirements', 'files', 'notDoing']) if (Array.isArray(x[name]) && !x[name].every(text)) out.push(`${name}: a list of texts`)
  if (Array.isArray(x.criteria)) for (const k of x.criteria) if (!text(k?.text) || !(text(k.check) || text(k.manual))) out.push(`criterion "${k?.text ?? '?'}": needs "check" with a command, or "manual" with what a person looks at`)
  if (Array.isArray(x.files)) for (const f of x.files.filter(text)) if (!f.startsWith('new:') && !repo.paths.some((p) => p === f || p.startsWith(`${f.replace(/\/$/, '')}/`))) out.push(`files: ${f} does not exist; write new:${f} if the task creates it`)
  if (Array.isArray(x.evidence)) {
    for (const e of x.evidence) if (!text(e?.absent) && !(text(e?.at) && text(e?.has) && flat(e.has).length >= 8)) out.push('evidence: {"at": "file", "has": "exact text from one line, 8 characters or more", "says"} or {"absent": "word|other word", "in": "src/**", "says"}')
    if (!x.evidence.some((e) => text(e?.has))) out.push('evidence: quote at least one place of this project; without it the suggestion would fit any project')
    if (type?.adds && !x.evidence.some((e) => text(e?.absent))) out.push(`a ${x.type} needs evidence that it does not exist yet: {"absent": "words it would be called in the code"}`)
  }
  return out.length ? out : untrue(x, repo, c)
}

// "Add a", "support for" say nothing about what an entry is. Word starts are enough: export, exports, exporting.
const VERBS = new Set('add make new show allow let support improve better provide create introduce implement enable into them their they can users user'.split(' '))
const stems = (t) => new Set([...wordsOf(t)].filter((w) => !VERBS.has(w)).map((w) => w.slice(0, 5)))
const common = (a, b) => [...a].filter((w) => b.has(w)).length
/** The entry that already says this, open or answered, or null. Compares words, not meaning. */
export function twin(x, list) {
  const title = stems(x.title)
  const body = stems(`${x.title} ${x.problem} ${x.solution}`)
  const places = new Set((x.files ?? []).filter((f) => !f.startsWith('new:')))
  let best = null
  for (const y of list) {
    const other = stems(y.title)
    const otherBody = stems(`${y.title} ${y.problem ?? ''} ${y.solution ?? ''}`)
    const shared = common(title, other)
    const t = shared / Math.max(1, Math.min(title.size, other.size))
    const b = (2 * common(body, otherBody)) / Math.max(1, body.size + otherBody.size)
    const sameTitle = title.size === other.size && shared === title.size
    const samePlace = (y.files ?? []).some((f) => places.has(f))
    if (sameTitle || (shared >= 2 && t > 0.7) || b >= 0.6 || (samePlace && ((shared >= 2 && t >= 0.5) || b >= 0.45))) { const score = t + b; if (!best || score > best.score) best = { y, score } }
  }
  return best?.y ?? null
}

/**
 * Worth: what it gives, squared, so that five trifles do not outrank one thing that matters, divided gently
 * by the effort. Proof, aims and risk lower it. Adding costs upkeep for as long as the code exists and
 * removing ends it, which is why an equal gain counts more when it comes from less code.
 */
export function worth(x, { weights = config().discovery.weights, trust = 1, warm = 0, size = 1 } = {}) {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0) || 1
  const gain = Object.entries(weights).reduce((n, [k, w]) => n + w * (x[k] ?? 1), 0) / sum
  const upkeep = x.upkeep === 'more' ? 0.9 : x.upkeep === 'less' ? 1.2 : 1
  return Math.round((4 * gain * gain * x.sure * (x.aligned ? 1 : 0.85) * [1, 0.92, 0.8][RISK[x.risk] ?? 0] * upkeep * trust * (1 + warm) * size) / x.effort ** 0.4)
}
/** Proof is counted here and not taken from whoever had the idea: true quotes from different places. */
export const proof = (x) => [0.5, 0.65, 0.8, 0.9, 1][Math.min(4, new Set(x.evidence.map((e) => (e.absent ? `-${e.absent}` : e.at.replace(/:\d+$/, '')))).size)]

export const backlog = (cwd) => { const kept = load('opportunities', {}, cwd); return { ...kept, decisions: kept.decisions ?? {}, ideas: kept.ideas ?? {}, looked: kept.looked ?? {} } }
/** Checks new entries one by one against everything known. Good ones are added; the others come back with the reason. */
export function admit(entries, { repo, known, ideas, now = new Date().toISOString(), c = config() }) {
  const added = []
  const refused = []
  for (const x of entries) {
    const because = refusals(x, repo, c)
    if (because.length) { refused.push({ title: x?.title ?? '(no title)', because }); continue }
    const same = twin(x, [...added, ...known])
    if (same && !(text(x.despite?.because) && x.despite.id === same.id)) {
      const answered = { dismissed: `the owner or a check said no${same.why ? `: ${same.why}` : ''}`, done: 'it is done', accepted: 'it is accepted and waits', blocked: `a run could not finish it${same.why ? `: ${same.why}` : ''}` }[same.state] ?? 'it is on the list'
      refused.push({ title: x.title, because: [`says the same as ${same.id} "${same.title}", and ${answered}. If it is something else, or something changed: "despite": {"id": "${same.id}", "because": "..."}`] })
      continue
    }
    const id = shortId(`idea\0${x.title}\0${x.despite?.because ?? ''}`)
    if (ideas[id]) { refused.push({ title: x.title, because: [`is on the list as ${id}`] }); continue }
    const entry = { ...Object.fromEntries([...Object.keys(SAID), 'type', 'basis', 'assumes', 'test', ...FACTORS, 'risk', 'evidence', 'files', 'requirements', 'criteria', 'notDoing', 'despite'].filter((k) => x[k] !== undefined).map((k) => [k, x[k]])), id, at: now }
    ideas[id] = entry
    added.push(entry)
  }
  return { added, refused }
}
