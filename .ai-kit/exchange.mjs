#!/usr/bin/env node
// Experience that is worth something in another project, and nothing else of this one. Off until the owner turns it on, in
// each direction ("exchange.out", "exchange.in"). Nothing is sent: it writes one file that a person can read and carry,
// and takes one in. What arrives is a guess here until something here proves it.
//   node .ai-kit/exchange.mjs                    what is on, what could leave, what came in and how it did
//   node .ai-kit/exchange.mjs mark <lesson> --as "<said so that it fits other projects>" --when "<topics>" [--needs "react, sql"]
//   node .ai-kit/exchange.mjs unmark <lesson>
//   node .ai-kit/exchange.mjs offer              word for word what would leave, and what is held back and why
//   node .ai-kit/exchange.mjs give <file>        writes it. Asks the owner
//   node .ai-kit/exchange.mjs weigh <file>       what of a file would be taken here, and why the rest not. Changes nothing
//   node .ai-kit/exchange.mjs take <file>        takes that in, as guesses. Asks the owner
//   node .ai-kit/exchange.mjs back <origin>      removes everything that came from there and nobody here confirmed
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { tree } from './docs.mjs'
import { MANIFESTS, ROOT, config, git, isMain, isPrivate } from './lib.mjs'
import { loosens, risky } from './evolve.mjs'
import { forbidden, lessons, put, relation, wordsOf } from './memory.mjs'
import { profile } from './perspectives.mjs'
import { cli, daysSince, load, locked, options, ownersYes, save, shortId, today } from './state.mjs'

const VERSION = 1
const LANGUAGES = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', go: 'go', rs: 'rust', rb: 'ruby', java: 'java', kt: 'kotlin', cs: 'csharp', php: 'php', swift: 'swift', dart: 'dart', vue: 'vue', svelte: 'svelte', sql: 'sql' }
const list = (t) => (t ?? '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/\p{C}|\p{Zl}|\p{Zp}/u.test(v)

/** What kind of project this is. tools stay here: they are compared with what a lesson needs, and never written into a file. */
export function kind(repo, c = config(), cwd = ROOT) {
  const p = profile(repo, { c })
  const counts = {}
  for (const [path] of p.product) { const l = LANGUAGES[path.split('.').pop()]; if (l) counts[l] = (counts[l] ?? 0) + 1 }
  const tools = new Set()
  for (const path of repo.paths.filter((x) => /(^|\/)(package\.json|requirements[^/]*\.txt)$/.test(x) || MANIFESTS.test(x)).slice(0, 20)) for (const [w] of repo.text(path).toLowerCase().matchAll(/[a-z][a-z0-9@/._-]{1,40}/g)) tools.add(w.replace(/^@/, ''))
  const n = p.product.length
  const commits = Number(git(['rev-list', '--count', 'HEAD'], { cwd, allowFail: true }).trim()) || 0
  return { languages: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([l]) => l), shape: Object.keys(p.traits), size: n < 50 ? 'small' : n < 500 ? 'medium' : 'large', age: commits < 100 ? 'young' : commits < 1000 ? 'grown' : 'old', tools }
}
export const has = (need, k) => [...k.languages, ...k.shape, k.size, k.age].includes(need) || k.tools.has(need) || [...k.tools].some((t) => t.split(/[/._-]/).includes(need))

/** Words that name a part of nearly every project, and nobody's in particular. */
const PLAIN = new Set('mail gmail users noreply github example test tests project template starter code main claude anthropic com org net the bot app apps dev web api core util utils ui lib libs cli docs tools server client common shared types config admin root user package packages name'.split(' '))
/** Names that would say whose project this is. */
function names(cwd, c, repo = tree(cwd)) {
  const out = new Set()
  const own = repo.paths.filter((p) => /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|composer\.json|go\.mod)$/.test(p)).slice(0, 200).map((p) => {
    if (/\.json$/.test(p)) try { return String(JSON.parse(repo.text(p)).name ?? '') } catch { return '' }
    return (/go\.mod$/.test(p) ? /^module\s+(\S+)/m : /^\s*name\s*=\s*["']([^"']+)["']/m).exec(repo.text(p))?.[1]
  })
  const remote = git(['config', '--get', 'remote.origin.url'], { cwd, allowFail: true }).trim().replace(/\.git$/, '')
  for (const n of [basename(cwd), ...own, ...remote.split(/[/:@]/).slice(-2)]) for (const part of [n, ...String(n ?? '').split('/')]) if (part) out.add(part.replace(/^@/, ''))
  for (const who of git(['log', '-n', '2000', '--format=%an%n%ae%n%cn%n%ce'], { cwd, allowFail: true }).split('\n')) { if (!who.includes('@')) out.add(who); for (const part of who.split(/[\s@.]+/)) if (part.length > (who.includes('@') ? 3 : 2)) out.add(part) }
  // What the owner lists counts as it stands, also an everyday word.
  return [...new Set([...c.exchange.names.map((n) => String(n).toLowerCase()), ...[...out].map((n) => String(n).toLowerCase()).filter((n) => n.length > 2 && !PLAIN.has(n))])].filter(Boolean)
}
const DEFINED = (w, flags = 'i') => new RegExp(`(?:function\\*?|const|let|var|class|def|type|interface|enum|struct|func|fn|trait|module|TABLE)\\s+["\`]?${w.replace(/\$/g, '\\$')}(?![\\w$])`, flags)
/** Why these words must not leave. Looks for names, places and code; whether a sentence gives away an idea, a person has to see. */
export function revealing(words, { cwd = ROOT, c = config(), repo = tree(cwd), who = names(cwd, c, repo) } = {}) {
  const out = [...forbidden(words, c)]
  const low = words.toLowerCase()
  const plain = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // A longer name is recognised however it is cut into words.
  const spelled = (n) => { const bare = [...n.replace(/[-_.\s]+/g, '')]; return bare.length >= 6 ? bare.map(plain).join('[-_.\\s]?') : n.split(/[-_.\s]+/).filter(Boolean).map(plain).join('[-_.\\s]*') }
  for (const n of who) if (new RegExp(`(^|[^\\p{L}\\p{N}])${spelled(n)}($|[^\\p{L}\\p{N}])`, 'u').test(low)) out.push(`names "${n}"`)
  if (/https?:\/\/|\bwww\.|\b\d{1,3}(\.\d{1,3}){3}\b/.test(words)) out.push('contains an address')
  if (/(^|\s)(~|\.{1,2})?\/[\w.-]+\/|[A-Za-z]:\\|\\\\\w/.test(words)) out.push('contains a path')
  for (const [w] of words.matchAll(/[\w@.-]*\/[\w@./-]+|\b[\w-]+\.[a-z]{1,5}\b/g)) if (repo.paths.some((p) => p === w || p.endsWith(`/${w}`) || p.startsWith(`${w.replace(/\/$/, '')}/`))) out.push(`names the place ${w}`)
  const own = [...new Set(words.match(/\b(?:[a-z]+[A-Z]\w*|[A-Z][a-z]+[A-Z]\w*|\w+_\w+|[A-Z]{2,}\d*|[A-Z][a-z]{2,})\b/g) ?? [])]
  if (own.length) { const code = repo.paths.filter((p) => /\.\w+$/.test(p) && !/\.(md|json|lock|svg)$/.test(p) && !isPrivate(p, c)).map((p) => repo.text(p)).filter((t) => t.length < 400_000); for (const w of own) if (code.some((t) => DEFINED(w, /^[A-Z][a-z]+$/.test(w) ? '' : 'i').test(t))) out.push(`names ${w}, which is defined in this project`) }
  if (/`[^`]{40,}`|=>|[{};]\s*$|\bcommit [0-9a-f]{7,}|\b[0-9a-f]{12,40}\b/.test(words)) out.push('contains code or a commit')
  return [...new Set(out)]
}

const book = (cwd) => ({ origin: null, marked: {}, came: {}, ...load('exchange', {}, cwd) })
/** What would leave, and what is held back. */
export function offer(cwd = ROOT, c = config()) {
  const b = book(cwd)
  const repo = tree(cwd)
  const who = names(cwd, c, repo)
  const known = new Map(lessons(cwd, c).map((l) => [l.id, l]))
  const go = []; const held = []
  for (const [id, m] of Object.entries(b.marked)) {
    const l = known.get(id)
    const why = !l ? ['the lesson is gone'] : [
      ...(l.outdated ? ['its proof is gone'] : []), ...(l.disputes?.length ? ['it is contradicted here'] : []), ...(l.usage.misled > l.usage.helped ? ['it misled more often than it helped'] : []),
      ...(l.kind === 'preference' ? ['what the owner prefers stays here'] : []), ...(l.why.startsWith('brought from elsewhere') && l.status === 'hypothesis' ? ['it came from elsewhere and was never confirmed here'] : []),
      ...revealing([m.as, ...m.when, ...m.needs].join('\n'), { cwd, c, repo, who }),
    ]
    if (why.length) held.push({ id, as: m.as, why })
    // The reason is a count. Its words name places, commits and what happened, which belongs to this project.
    else go.push({ id: shortId(m.as), lesson: m.as, when: m.when, needs: m.needs, kind: l.kind, proof: l.status === 'fact' ? 'proved in its project' : l.status === 'hypothesis' ? 'a guess' : 'observed', tasks: Math.max(l.sources?.length ?? 0, l.seen ?? 1), helped: l.usage.helped, checked: l.checked })
  }
  return { go, held }
}
/** One lesson of a file, judged for this project: null, or why it is not taken. */
export function unsuited(l, k, c = config()) {
  if (!l || !text(l.lesson, 300) || !Array.isArray(l.when) || !l.when.length || l.when.length > 12 || !l.when.every((w) => text(w, 60)) || !Array.isArray(l.needs) || !l.needs.every((w) => text(w, 40))) return 'incomplete'
  if (l.when.some((w) => w === '*' || /[/*]/.test(w))) return 'claims to hold everywhere, or for places it cannot know'
  // Written by somebody nobody here knows, and read by an agent.
  const bad = [...new Set([l.lesson, ...l.when, ...l.needs].flatMap((t) => [...loosens(t, c), ...risky(t), ...(/https?:\/\/|\bwww\./.test(t) ? ['contains an address'] : [])]))]
  if (bad.length) return bad.join('; ')
  const lacks = l.needs.filter((n) => !has(n.toLowerCase(), k))
  if (lacks.length) return `needs ${lacks.join(', ')}, which is not used here`
  if (!/^\d{4}-\d\d-\d\d$/.test(l.checked ?? '') || daysSince(l.checked) > 2 * c.memory.days) return `nobody has confirmed it since ${/^\d{4}-\d\d-\d\d$/.test(l.checked ?? '') ? l.checked : 'an unknown day'}`
  if (daysSince(l.checked) < -1) return 'its date lies in the future'
  return null
}
function parse(path, cwd) {
  let d
  try { d = JSON.parse(readFileSync(resolve(cwd, path), 'utf8')) } catch { throw new Error('a file written by "give"') }
  if (!d || typeof d !== 'object' || typeof d.origin !== 'string' || d.format !== 'ai-kit experience' || d.version !== VERSION || !/^[0-9a-f]{12}$/.test(d.origin ?? '') || !Array.isArray(d.lessons)) throw new Error(`no experience of version ${VERSION}`)
  return d
}
/** What is known here is not touched by what comes from elsewhere: neither made surer nor put in doubt. */
function known(l, own) {
  const x = own.find((y) => relation(l, y) === 'same')
  if (x) return `known here already: ${x.id}`
  const y = own.find((z) => relation(l, z) === 'opposite')
  return y ? `contradicts what is known here: ${y.id} ${y.lesson}` : null
}
/** How well the project it comes from resembles this one: only for the reader; a different one can teach as well. */
const alike = (from, k) => { const same = [...(Array.isArray(from?.languages) ? from.languages : []).filter((l) => k.languages.includes(l)), ...(Array.isArray(from?.shape) ? from.shape : []).filter((s) => k.shape.includes(s))]; return same.length ? `alike in ${same.join(', ')}` : 'a different kind of project' }
const allowed = (way, c) => { if (!c.exchange[way]) throw new Error(`"exchange.${way}" is off in .ai-kit/config.json. The owner turns it on`) }

/** What came in and how it did here: confirmed, contradicted by use, or never needed. */
export function fared(cwd = ROOT, c = config()) {
  const b = book(cwd)
  const known = new Map(lessons(cwd, c).map((l) => [l.id, l]))
  return Object.entries(b.came).map(([origin, x]) => {
    const now = x.ids.map((id) => known.get(id)).filter(Boolean)
    const good = now.filter((l) => l.status !== 'hypothesis' || l.usage.helped > l.usage.misled)
    return { origin, at: x.at, taken: x.ids.length, left: now.length, proved: good.length, misled: now.filter((l) => l.usage.misled > l.usage.helped).length, unused: now.filter((l) => !l.usage.given).length }
  })
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest)
  const [id] = o._
  if (!command) {
    const { go, held } = offer(cwd, c)
    const came = fared(cwd, c)
    return [`out: ${c.exchange.out ? 'on' : 'off'}, in: ${c.exchange.in ? 'on' : 'off'}. Nothing leaves or arrives by itself`, `${go.length} could leave, ${held.length} held back: offer`,
      ...came.map((x) => `from ${x.origin} on ${x.at}: ${x.taken} taken, ${x.proved} held true here, ${x.misled} misled, ${x.unused} never needed`),
      ...came.filter((x) => x.misled > x.proved).map((x) => `- ${x.origin} misled more often than it helped: exchange.mjs back ${x.origin}`)].join('\n')
  }
  if (command === 'mark') {
    const l = lessons(cwd, c).find((x) => x.id === id)
    if (!l) throw new Error(`no lesson ${id ?? ''}: node .ai-kit/memory.mjs list`)
    const m = { as: (o.as ?? '').replace(/\s+/g, ' ').trim(), when: list(o.when), needs: list(o.needs), at: today() }
    if (!text(m.as, 300) || !m.when.length) throw new Error('--as "<the lesson, said so that it fits other projects>" and --when "<topics>"')
    if (m.when.some((w) => w === '*' || /[/*]/.test(w))) throw new Error('--when: topics, such as forms or migrations. Places of this project mean nothing elsewhere')
    if (wordsOf(m.as).size < 4) throw new Error('--as: too short to be understood by somebody who was not here')
    const no = revealing([m.as, ...m.when, ...m.needs].join('\n'), { cwd, c })
    if (no.length) throw new Error(`it would give away something of this project: ${no.join('; ')}`)
    locked('exchange', cwd, () => { const b = book(cwd); b.marked[id] = m; save('exchange', b, cwd) })
    return `marked: ${m.as}. It leaves only with "give"`
  }
  if (command === 'unmark') return locked('exchange', cwd, () => { const b = book(cwd); if (!b.marked[id]) throw new Error('not marked'); delete b.marked[id]; save('exchange', b, cwd); return 'stays here' })
  if (command === 'offer') {
    const { go, held } = offer(cwd, c)
    const k = kind(tree(cwd), c, cwd)
    return [go.length ? `This and nothing else would leave, with "${[...k.languages, ...k.shape, k.size, k.age].join(', ')}" as the kind of project:` : 'nothing would leave', ...go.map((l) => `- ${l.lesson}\n  when: ${l.when.join(', ')}${l.needs.length ? `; needs ${l.needs.join(', ')}` : ''}; ${l.proof}, ${l.tasks} task(s), last confirmed ${l.checked}`), ...held.map((h) => `HELD BACK  ${h.id} ${h.as}\n  ${h.why.join('; ')}`), go.length ? 'A script finds names, places and code. Whether a sentence gives away how this business works, only a person can see: let the owner read it.' : ''].filter(Boolean).join('\n')
  }
  if (command === 'give') {
    allowed('out', c)
    if (!id) throw new Error('give <file>')
    const { go } = offer(cwd, c)
    if (!go.length) throw new Error('nothing is marked that may leave: mark, then offer')
    const path = resolve(cwd, id)
    if (existsSync(path)) throw new Error(`${id} exists already`)
    ownersYes('exchange', 'give', id, cwd)
    const origin = locked('exchange', cwd, () => { const b = book(cwd); b.origin ??= randomBytes(6).toString('hex'); save('exchange', b, cwd); return b.origin })
    const { tools: _, ...from } = kind(tree(cwd), c, cwd)
    writeFileSync(path, `${JSON.stringify({ format: 'ai-kit experience', version: VERSION, origin, written: today(), from, lessons: go }, null, 1)}\n`)
    return `${go.length} lesson(s) written to ${id}. Read it before you pass it on`
  }
  if (command === 'weigh' || command === 'take') {
    if (!id) throw new Error(`${command} <file>`)
    const d = parse(id, cwd)
    const b = book(cwd)
    if (d.origin === b.origin) throw new Error('this file was written here')
    const k = kind(tree(cwd), c, cwd)
    const own = lessons(cwd, c)
    const judged = d.lessons.slice(0, 100).map((l) => ({ l, no: unsuited(l, k, c) ?? known(l, own) }))
    const fits = judged.filter((x) => !x.no)
    const said = judged.map(({ l, no }) => (no ? `not taken  ${(typeof l?.lesson === 'string' ? l.lesson : '?').replace(/\p{C}/gu, '?').slice(0, 100)}\n  ${no}` : `fits  ${l.lesson}\n  when: ${l.when.join(', ')}; ${['proved in its project', 'observed'].includes(l.proof) ? l.proof : 'a guess'} there`))
    if (command === 'weigh') return [`${alike(d.from, k)}`, ...said, `${fits.length} of ${judged.length} would be taken, each as a guess`].join('\n')
    allowed('in', c)
    if (!fits.length) return { text: [...said, 'nothing of it fits here'].join('\n'), code: 1 }
    ownersYes('exchange', 'take', id, cwd)
    const results = fits.map(({ l }) => put({ lesson: l.lesson, when: l.when, why: `brought from elsewhere (${d.origin}), ${l.proof === 'proved in its project' ? 'proved' : 'seen'} there, not here`, kind: ['project', 'experience', 'decision'].includes(l.kind) ? (l.kind === 'project' ? 'experience' : l.kind) : 'experience', status: 'hypothesis', source: `origin ${d.origin}` }, { cwd, c }))
    locked('exchange', cwd, () => { const n = book(cwd); const x = n.came[d.origin] ?? { ids: [] }; n.came[d.origin] = { at: today(), ids: [...new Set([...x.ids, ...results.filter((r) => ['added', 'disputed', 'replaced'].includes(r.did)).map((r) => r.id)])] }; save('exchange', n, cwd) })
    return [...said.filter((s) => s.startsWith('not')), ...results.map((r) => `${r.did}: ${r.text}`), 'They are shown only right where they fit, as guesses. "confirm" what proves true here; --misled what does not.'].join('\n')
  }
  if (command === 'back') return locked('exchange', cwd, () => {
    const b = book(cwd)
    if (!b.came[id]) throw new Error(`nothing came from ${id ?? '?'}`)
    const s = load('memory', { records: [] }, cwd)
    const mine = new Set(b.came[id].ids)
    // What was confirmed here is this project's own experience by now.
    const gone = (s.records ?? []).filter((l) => mine.has(l.id) && l.status === 'hypothesis' && !(l.sources ?? []).some((x) => !x.startsWith('origin ')))
    save('memory', { ...s, records: s.records.filter((l) => !gone.includes(l)) }, cwd)
    delete b.came[id]; save('exchange', b, cwd)
    return `${gone.length} removed, ${mine.size - gone.length} stay because they were confirmed, changed or gone already`
  })
  throw new Error('commands: (none), mark, unmark, offer, give, weigh, take, back')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
