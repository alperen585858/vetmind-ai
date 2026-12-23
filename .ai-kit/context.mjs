#!/usr/bin/env node
// What to read for a task, and what was found out before. Ranks files by the words of the task, by who imports whom and
// by what changed together, names the lines worth opening, and stops at a budget. No model, no service, no dependency:
// it compares words, so it finds what is named after what it does, and misses what is not.
//   node .ai-kit/context.mjs "<the task>" [--files a,b] [--chars 40000] [--json]   the reading list, and what was left out
//   node .ai-kit/context.mjs keep <file|->        {"question", "answer", "sources": ["src/a.js:10-24"]}: for the next time
//   node .ai-kit/context.mjs known ["<words>"]    answers whose sources still say the same; the others are named as outdated
//   node .ai-kit/context.mjs forget <id>
//   node .ai-kit/context.mjs map                  the parts of this repository, their entry points and what most depends on
//   node .ai-kit/context.mjs check [--commits 40] how good the list is, measured on past commits, beside a simple guess
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { isLivingDoc } from './docs.mjs'
import { SOURCE } from './hygiene.mjs'
import { ROOT, config, git, isCode, isMain, isPrivate, isTest, matches } from './lib.mjs'
import { forbidden, relation, wordsOf } from './memory.mjs'
import { history } from './quality.mjs'
import { cli, daysSince, load, log, locked, options, readLog, save, shortId, today } from './state.mjs'
import { outline } from './where.mjs'

const KIT = ['.ai-kit/**', '.claude/**']
const VERSION = 1
const COMMON = new Set('the a an and or of to in on for with from is are be was were not no it this that when if then else always never use do does before after by as at must should can will may has have had its their they them there which what who how all any one two so than into out only also const let var function return import export default class new true false null undefined async await self def elif try catch except raise throw public private static void string number boolean int str type interface add fix feat chore docs refactor test tests make made change changed'.split(' '))
const stem = (w) => (w.length > 5 ? w.replace(/(?:ations?|ings?|edly|ed|ies|es|s)$/, '') : w.length > 3 ? w.replace(/s$/, '') : w)
/** Words of a text or of code: createOrderItem is create, order, item. */
export const terms = (text) => (text.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{L})(\d)/gu, '$1 $2').replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2').toLowerCase().match(/[\p{L}\d]+/gu) ?? []).filter((w) => w.length > 2 && w.length < 30 && !COMMON.has(w) && !/^\d+$/.test(w)).map(stem)
const tally = (list) => { const n = Object.create(null); for (const w of list) n[w] = (n[w] ?? 0) + 1; return n }

const IMPORTS = [/\b(?:from|import|require\(|import\()\s*['"]([^'"\n]+)['"]/g, /^\s*from\s+([\w.]+)\s+import\b/gm, /^\s*import\s+([\w.]+)/gm, /^\s*(?:pub\s+)?(?:use|mod)\s+([\w:]+)/gm, /^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/gm]
/** What has to be known about one text. Depends on the text and its ending only, so it is kept by content. */
export function digest(path, text) {
  const parts = outline(path, text).split('\n').slice(1).flatMap((l) => { const m = /^ {2}(\d+)-(\d+) {2}(.*)$/.exec(l); return m ? [[Number(m[1]), Number(m[2]), m[3]]] : [] })
  const words = Object.fromEntries(Object.entries(tally(terms(text))).sort((a, b) => b[1] - a[1]).slice(0, 700))
  return { n: text.length, l: text.split('\n').length, w: words, d: [...new Set(parts.flatMap(([, , name]) => terms(name)))].slice(0, 300), i: [...new Set(IMPORTS.flatMap((re) => [...text.matchAll(re)].map((m) => m[1])))].slice(0, 80) }
}
const useful = (p, c) => !isPrivate(p, c) && !matches(p, KIT) && !matches(p, c.hygiene.ignore) && (SOURCE.test(p) || /\.(md|sql|sh|css|scss|html)$/.test(p)) && !/(^|\/)(vendor|node_modules|third_party|generated|dist|build)\/|\.min\.|(^|\/)CHANGELOG/.test(p)
const blobOf = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')

/** The repository with a digest for every file. Only contents that were never seen are read. */
export function index(cwd = ROOT, c = config()) {
  const kept = load('index', {}, cwd)
  const old = kept.version === VERSION ? kept.files : {}
  const staged = new Map(git(['ls-files', '-s', '-z'], { cwd }).split('\0').filter(Boolean).map((l) => { const [meta, path] = l.split('\t'); return [path, meta.split(' ')[1]] }))
  const touched = new Set([...git(['diff-files', '--name-only', '-z'], { cwd }), ''].join('').split('\0').concat(git(['ls-files', '-o', '--exclude-standard', '-z'], { cwd }).split('\0')).filter(Boolean))
  const files = new Map()
  const fresh = {}
  let read = 0
  for (const path of [...new Set([...staged.keys(), ...touched])].filter((p) => useful(p, c)).slice(0, 8000)) {
    let id = touched.has(path) ? null : staged.get(path)
    const key = (i) => `${i}${posix.extname(path)}`
    if (!id || !old[key(id)]) {
      let buf
      try { buf = readFileSync(join(cwd, path)) } catch { continue }
      if (buf.length > 400_000 || buf.includes(0)) continue
      id ??= blobOf(buf)
      if (!old[key(id)]) { read++; fresh[key(id)] = digest(path, buf.toString('utf8')) }
    }
    files.set(path, { id, ...(old[key(id)] ?? fresh[key(id)]) })
  }
  // What no file has any more is forgotten, unless another branch may still come back to it soon.
  if (read) locked('index', cwd, () => save('index', { version: VERSION, files: Object.fromEntries(Object.entries({ ...old, ...fresh }).slice(-Math.max(2000, files.size * 2))) }, cwd))
  return { files, read, text: (p) => { try { return readFileSync(join(cwd, p), 'utf8') } catch { return '' } } }
}

const ENDINGS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.py', '.rb', '.rs', '.go', '.php', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/__init__.py', '/mod.rs']
/** path -> the files of this repository it imports. What cannot be resolved is left out, not guessed. */
export function graph(files) {
  const byTail = new Map()
  for (const p of files.keys()) if (SOURCE.test(p)) { const bare = p.replace(/\.\w+$/, '').replace(/\/(index|__init__|mod)$/, ''); const last = bare.split('/').pop(); (byTail.get(last) ?? byTail.set(last, []).get(last)).push([bare, p]) }
  const out = new Map()
  for (const [path, d] of files) {
    const to = new Set()
    for (const spec of d.i) {
      if (spec.startsWith('.') && /[/]/.test(spec)) {
        const base = posix.normalize(posix.join(posix.dirname(path), spec))
        const hit = ENDINGS.map((e) => base + e).find((p) => files.has(p)) ?? ENDINGS.map((e) => base.replace(/\.jsx?$/, '') + e).find((p) => files.has(p))
        if (hit) to.add(hit)
        continue
      }
      const steps = spec.replace(/^(@|~|#)\//, '').split(/[./:]+/).filter((s) => s && !['crate', 'super', 'self'].includes(s))
      // The longest end that names one file and not several. A single word has to stand in the same folder.
      for (let from = 0; from < steps.length; from++) {
        const tail = steps.slice(from).join('/')
        const hits = (byTail.get(steps.at(-1)) ?? []).filter(([bare]) => bare === tail || bare.endsWith(`/${tail}`)).filter(([, p]) => steps.length - from > 1 || posix.dirname(p) === posix.dirname(path))
        if (hits.length === 1) { to.add(hits[0][1]); break }
      }
    }
    to.delete(path)
    out.set(path, to)
  }
  return out
}
const reversed = (g) => { const out = new Map(); for (const [a, to] of g) for (const b of to) (out.get(b) ?? out.set(b, new Set()).get(b)).add(a); return out }

/** Any word can be asked for, also one that every object has as a property. */
const times = (d, w) => (Object.hasOwn(d.w, w) ? d.w[w] : 0)
/** Files for these words, best first: [{path, score, why}]. commits: what changed together, newest first. */
export function rank(task, { files, seeds = [], commits = [], links = graph(files), only = () => true }) {
  const wanted = [...new Set(terms(task))]
  const all = [...files].filter(([p]) => only(p))
  const mean = all.reduce((n, [, d]) => n + d.n, 0) / Math.max(1, all.length) || 1
  const field = new Map(all.map(([p, d]) => [p, { path: new Set(terms(p.replace(/\.\w+$/, ''))), names: new Set(d.d) }]))
  const rare = Object.fromEntries(wanted.map((w) => { const n = all.filter(([p, d]) => times(d, w) || field.get(p).path.has(w)).length; return [w, Math.log(1 + (all.length - n + 0.5) / (n + 0.5))] }))
  const own = new Map()
  for (const [p, d] of all) {
    const f = field.get(p)
    let s = 0
    const hit = []
    for (const w of wanted) {
      const n = times(d, w) + (f.path.has(w) ? 6 : 0) + (f.names.has(w) ? 3 : 0)
      if (!n) continue
      hit.push([rare[w] * (f.path.has(w) ? 2 : 1), w])
      s += rare[w] * ((n * 2.2) / (n + 1.2 * (0.4 + (0.6 * d.n) / mean)))
    }
    if (s) own.set(p, { s: s * Math.sqrt(hit.length / wanted.length), hit: hit.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, w]) => w) })
  }
  const best = Math.max(1, ...[...own.values()].map((x) => x.s))
  for (const p of seeds) if (files.has(p)) own.set(p, { s: best * 1.5, hit: own.get(p)?.hit ?? [], named: true })
  const back = reversed(links)
  const together = new Map()
  const lead = [...own].sort((a, b) => b[1].s - a[1].s).slice(0, 5).map(([p]) => p)
  for (const x of commits) if (x.files.length < 16) for (const a of lead) if (x.files.includes(a)) for (const b of x.files) if (b !== a) { const k = `${a}\0${b}`; together.set(k, (together.get(k) ?? 0) + 1) }
  const changes = tally(commits.flatMap((x) => x.files))
  const out = new Map([...own].map(([path, x]) => [path, { path, score: x.s, why: x.named ? 'named for this task' : `speaks of ${x.hit.join(', ')}` }]))
  const lift = (path, more, why) => { if (!only(path) || !files.has(path)) return; const x = out.get(path); if (!x) out.set(path, { path, score: more, why }); else { x.score += more; if (more > x.score / 2) x.why += `; ${why}` } }
  for (const a of lead) {
    const s = own.get(a).s
    for (const b of links.get(a) ?? []) lift(b, s * 0.2, `${a} uses it`)
    const users = back.get(a) ?? new Set()
    for (const b of users) lift(b, (s * 0.25) / Math.sqrt(Math.max(1, users.size / 3)), `uses ${a}`)
    for (const [k, n] of together) { const [x, b] = k.split('\0'); if (x === a && n > 1) lift(b, (s * 0.35 * n) / Math.max(3, changes[a]), `changed ${n} times together with ${a}`) }
  }
  return [...out.values()].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
}

/** The lines of a file that speak of the task: a small file whole, of a large one at most three parts. */
export function parts(path, text, wanted) {
  const lines = text.split('\n')
  if (text.length <= 5000) return [{ from: 1, to: lines.length, size: text.length, name: 'whole' }]
  const found = outline(path, text).split('\n').slice(1).flatMap((l) => { const m = /^ {2}(\d+)-(\d+) {2}(.*)$/.exec(l); return m ? [{ from: Number(m[1]), to: Number(m[2]), name: m[3].trim().slice(0, 70) }] : [] })
  const scored = found.map((p) => {
    const body = lines.slice(p.from - 1, p.to).join('\n')
    const inside = tally(terms(body))
    const named = new Set(terms(p.name))
    return { ...p, size: body.length, score: wanted.reduce((n, w) => n + (named.has(w) ? 3 : 0) + Math.min(3, inside[w] ?? 0) * 0.5, 0) }
  }).filter((p) => p.score > 0 && p.size < 12_000).sort((a, b) => b.score - a.score || a.size - b.size)
  return scored.filter((p) => p.score >= (scored[0]?.score ?? 0) * 0.4).slice(0, 3).map(({ score, ...p }) => p).sort((a, b) => a.from - b.from)
}

/** @returns {read: [{path, parts, why, size}], tests, docs, answers, left, size} */
export function reading(task, { cwd = ROOT, c = config(), seeds = [], chars = c.context.maxChars, commits = null } = {}) {
  const ix = index(cwd, c)
  const links = graph(ix.files)
  const past = commits ?? history(cwd)
  const wanted = [...new Set(terms(task))]
  const code = (p) => SOURCE.test(p) && isCode(p, c) && !isTest(p, c)
  const list = rank(task, { files: ix.files, seeds, commits: past, links, only: code })
  const top = list.filter((x) => x.score >= (list[0]?.score ?? 0) * 0.3)
  const read = []
  const left = []
  let room = chars
  for (const x of top) {
    let ps = parts(x.path, ix.text(x.path), wanted)
    // Also the first one keeps to the budget: rather its first part, or only its name.
    while (!read.length && ps.reduce((n, p) => n + p.size, 0) > room) ps = ps.slice(0, -1)
    const size = ps.reduce((n, p) => n + p.size, 0)
    if (read.length >= c.context.maxFiles || (size > room && read.length)) { left.push(x.path); continue }
    room -= size
    read.push({ path: x.path, why: x.why, parts: ps, size })
  }
  const chosen = new Set(read.map((x) => x.path))
  const back = reversed(links)
  const tests = [...new Set(read.flatMap((x) => { const name = posix.basename(x.path).replace(/\.\w+$/, ''); return [...(back.get(x.path) ?? []), ...[...ix.files.keys()].filter((p) => posix.basename(p).split(/[._-]/).join(' ').includes(name.split(/[._-]/).join(' ')))].filter((p) => isTest(p, c)) }))].slice(0, 5)
  const docs = rank(task, { files: ix.files, links: new Map(), only: (p) => isLivingDoc(p, c) }).slice(0, 2).flatMap((x) => { const p = parts(x.path, ix.text(x.path), wanted).filter((q) => q.size <= Math.max(0, room)).slice(0, 1); room -= p.reduce((n, q) => n + q.size, 0); return p.length ? [{ path: x.path, parts: p }] : [] })
  const usersOf = read.map((x) => [x.path, [...(back.get(x.path) ?? [])].filter((p) => code(p) && !chosen.has(p))]).filter(([, u]) => u.length)
  return { read, tests, docs, left: left.slice(0, 8), more: Math.max(0, left.length - 8), users: usersOf, size: chars - room, answers: answers(cwd, task).filter((a) => a.state !== 'outdated').slice(0, 3), indexed: ix.files.size, refreshed: ix.read }
}
const place = (path, ps) => (ps.length ? `${path}:${ps.map((p) => `${p.from}-${p.to}`).join(',')}` : path)
export function readingText(r) {
  if (!r.read.length && !r.answers.length) return 'no file here speaks of that. Use the words of the code, or name a file with --files'
  return [
    ...r.answers.map(answerText),
    r.read.length ? `Read first (about ${Math.round(r.size / 4 / 100) / 10}k tokens; found by words, imports and history, not by understanding):` : '',
    ...r.read.map((x) => `  ${place(x.path, x.parts)}  ${x.parts.length ? '' : '[large; which part, its outline says: where.mjs] '}${x.why}`),
    ...r.docs.map((d) => `  ${place(d.path, d.parts)}  ${d.parts[0].name}`),
    r.tests.length ? `Tests: ${r.tests.join(', ')}` : '',
    r.users.length ? `Also use these, look before changing what they rely on: ${r.users.slice(0, 3).map(([p, u]) => `${p} <- ${u.slice(0, 4).join(', ')}${u.length > 4 ? ` and ${u.length - 4} more` : ''}`).join('; ')}` : '',
    r.left.length ? `Left out: ${r.left.join(', ')}${r.more ? ` and ${r.more} more` : ''}` : '',
  ].filter(Boolean).join('\n')
}

const flat = (t) => t.replace(/\s+/g, ' ').trim()
const LINES = /^(.+?):(\d+)(?:-(\d+))?$/
/** Whether the cited lines still stand in their file: the same, moved, or null. Moved only where these words were in the file
 * once, then and now: a second place with the same words is not the place that was meant. */
function stands(s, text) {
  const lines = text.split('\n')
  const same = (from) => shortId(flat(lines.slice(from - 1, from - 1 + s.count).join('\n'))) === s.says
  if (!s.once) return shortId(text) === s.file ? s.from : null
  if (same(s.from)) return s.from
  const found = lines.flatMap((_, i) => (same(i + 1) ? [i + 1] : []))
  return found.length === 1 ? found[0] : null
}
/** Everything found out before, with what is left of its sources. Fitting the words, best first; all without words. */
export function answers(cwd = ROOT, about = '', c = config()) {
  const wanted = new Set(terms(about))
  const texts = new Map()
  const read = (p) => { if (!texts.has(p)) texts.set(p, existsSync(join(cwd, p)) && !isPrivate(p, c) ? readFileSync(join(cwd, p), 'utf8') : ''); return texts.get(p) }
  return Object.values(load('answers', {}, cwd)).flatMap((a) => {
    const mine = new Set(terms(`${a.question} ${a.sources.map((s) => s.path).join(' ')}`))
    const both = [...wanted].filter((w) => mine.has(w)).length
    const fit = wanted.size ? both / Math.min(wanted.size, mine.size) : 1
    if (wanted.size && (fit < 0.34 || (both < 2 && wanted.size > 1))) return []
    const now = a.sources.map((s) => ({ ...s, at: stands(s, read(s.path)), elsewhere: shortId(read(s.path)) !== s.file }))
    const gone = now.filter((s) => s.at === null)
    return [{ ...a, fit, sources: now, state: gone.length ? 'outdated' : now.some((s) => s.elsewhere) ? 'cited lines unchanged, the files around them not' : 'holds', gone: gone.map((s) => `${s.path}:${s.from}`) }]
  }).sort((a, b) => b.fit - a.fit || b.added.localeCompare(a.added))
}
const answerText = (a) => `Found out before (${a.id}, ${a.added}${a.state === 'holds' ? ', its sources are unchanged' : a.state === 'outdated' ? `, OUTDATED: ${a.gone.join(', ')} changed` : `; ${a.state}`}${a.disputes?.length ? `; CONTRADICTED by ${a.disputes.join(', ')}` : ''}): ${a.question}\n  ${a.answer}\n  ${a.sources.map((s) => `${s.path}:${s.at ?? s.from}${s.count > 1 ? `-${(s.at ?? s.from) + s.count - 1}` : ''}`).join(', ')}`
export const knownText = (list) => list.map(answerText).join('\n')

export function keep(d, cwd = ROOT, c = config()) {
  const text = (v) => typeof v === 'string' && v.trim().length > 0
  if (!text(d?.question) || !text(d.answer) || !Array.isArray(d.sources) || !d.sources.length) throw new Error('{"question": "...", "answer": "the conclusion", "sources": ["src/a.js:10-24"]}')
  if (d.question.length > 200 || d.answer.length > 1200) throw new Error('a question of at most 200 and an answer of at most 1200 characters: the conclusion, not the search')
  const bad = forbidden(`${d.question}\n${d.answer}`, c)
  if (bad.length) throw new Error(`not kept: ${bad.join('; ')}`)
  const sources = d.sources.slice(0, 12).map((s) => {
    const [, path, from, to] = LINES.exec(s) ?? []
    if (!path || isPrivate(path, c) || path.startsWith('/') || path.split('/').includes('..') || !existsSync(join(cwd, path))) throw new Error(`${s}: file:line or file:from-to of this project`)
    const lines = readFileSync(join(cwd, path), 'utf8').split('\n')
    const [a, b] = [Number(from), Number(to ?? from)]
    if (a < 1 || b < a || b > lines.length || b - a > 80) throw new Error(`${s}: lines that exist, at most 80`)
    const body = flat(lines.slice(a - 1, b).join('\n'))
    if (body.length < 8) throw new Error(`${s}: says too little to notice when it changes`)
    // Only what is needed to notice a change; the code itself is not copied.
    return { path, from: a, count: b - a + 1, says: shortId(body), once: lines.filter((_, i) => flat(lines.slice(i, i + b - a + 1).join('\n')) === body).length === 1, file: shortId(lines.join('\n')) }
  })
  return locked('answers', cwd, () => {
    const all = load('answers', {}, cwd)
    const id = shortId(d.question.toLowerCase())
    const now = { id, question: flat(d.question), answer: flat(d.answer), sources, added: today() }
    // The same question asked again is answered anew. Two that say the opposite are both shown.
    const like = answers(cwd, d.question, c).filter((a) => a.id !== id)
    const again = like.filter((a) => { const [x, y] = [wordsOf(a.question), wordsOf(d.question)]; return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size) >= 0.8 })
    for (const a of again) delete all[a.id]
    const near = (a) => like.some((x) => x.id === a.id) || a.sources.some((x) => sources.some((y) => x.path === y.path))
    const against = answers(cwd, '', c).filter((a) => a.id !== id && near(a) && !again.some((x) => x.id === a.id) && a.state !== 'outdated' && relation({ lesson: a.answer, when: ['*'] }, { lesson: d.answer, when: ['*'] }) === 'opposite')
    for (const a of against) all[a.id].disputes = [...new Set([...(all[a.id].disputes ?? []), id])]
    all[id] = { ...now, ...(against.length ? { disputes: against.map((a) => a.id) } : {}) }
    const old = Object.values(all).sort((a, b) => a.added.localeCompare(b.added)).slice(0, -c.context.maxAnswers)
    for (const a of old) delete all[a.id]
    save('answers', all, cwd)
    return { id, replaced: again.map((a) => a.id), against: against.map((a) => a.id) }
  })
}

/** What a session gets to know a repository with: small enough to be read each time. */
export function map(cwd = ROOT, c = config()) {
  const { files } = index(cwd, c)
  const links = graph(files)
  const back = reversed(links)
  const code = [...files.keys()].filter((p) => SOURCE.test(p) && isCode(p, c) && !isTest(p, c))
  const areaOf = (p) => { const d = p.split('/').slice(0, -1); return d.slice(0, d[0] === 'src' || d[0] === 'packages' || d[0] === 'apps' ? 3 : 2).join('/') || '(top)' }
  const areas = new Map()
  for (const p of code) (areas.get(areaOf(p)) ?? areas.set(areaOf(p), []).get(areaOf(p))).push(p)
  const rows = [...areas].sort((a, b) => b[1].length - a[1].length).slice(0, 14).map(([name, list]) => {
    const words = Object.entries(list.flatMap((p) => files.get(p).d).reduce((n, w) => { n[w] = (n[w] ?? 0) + 1; return n }, Object.create(null))).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w)
    const to = tally(list.flatMap((p) => [...links.get(p)].map(areaOf).filter((a) => a !== name)))
    return `  ${name}: ${list.length} files, ${list.reduce((n, p) => n + files.get(p).l, 0)} lines; ${words.join(', ')}${Object.keys(to).length ? `; uses ${Object.entries(to).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([a]) => a).join(', ')}` : ''}`
  })
  const hubs = code.map((p) => [p, [...(back.get(p) ?? [])].filter((u) => !isTest(u, c)).length]).filter(([, n]) => n > 2).sort((a, b) => b[1] - a[1]).slice(0, 8)
  const starts = code.filter((p) => links.get(p).size && ![...(back.get(p) ?? [])].some((u) => !isTest(u, c))).sort((a, b) => links.get(b).size - links.get(a).size).slice(0, 8)
  const circles = code.filter((p) => [...links.get(p)].some((q) => links.get(q)?.has(p) && p < q)).flatMap((p) => [...links.get(p)].filter((q) => links.get(q)?.has(p) && p < q).map((q) => `${p} <-> ${q}`)).slice(0, 5)
  return [`${code.length} code files, ${[...files.keys()].filter((p) => isTest(p, c)).length} tests`, ...rows, hubs.length ? `most depends on: ${hubs.map(([p, n]) => `${p} (${n})`).join(', ')}` : '', starts.length ? `nothing imports these, so work starts there: ${starts.join(', ')}` : '', circles.length ? `import each other: ${circles.join('; ')}` : ''].filter(Boolean).join('\n')
}

/**
 * Each past commit as a task: its subject is the question, the files it changed are the answer, and the tree is the one
 * before it. Subjects are written by whoever knows the answer, so real tasks are harder than this.
 */
export function measure({ cwd = ROOT, c = config(), commits = 40, size = c.context.maxFiles } = {}) {
  const past = history(cwd, 720)
  const code = (p) => SOURCE.test(p) && isCode(p, c) && !isTest(p, c) && useful(p, c)
  const kept = load('index', {}, cwd)
  const seen = kept.version === VERSION ? { ...kept.files } : {}
  const rows = []
  for (const [i, x] of past.entries()) {
    if (rows.length >= commits) break
    const changed = x.files.filter(code)
    if (!changed.length || changed.length > 12) continue
    const list = git(['ls-tree', '-r', '-z', `${x.commit}^`], { cwd, allowFail: true }).split('\0').filter(Boolean).map((l) => { const [meta, path] = l.split('\t'); return [path, meta.split(' ')[2]] }).filter(([p]) => code(p))
    const there = new Set(list.map(([p]) => p))
    const answer = changed.filter((p) => there.has(p))
    // With so few files any list is right.
    if (!answer.length || list.length < size * 2) continue
    const missing = list.filter(([p, id]) => !seen[`${id}${posix.extname(p)}`])
    if (missing.length) {
      const out = execFileSync('git', ['cat-file', '--batch'], { cwd, input: missing.map(([, id]) => id).join('\n'), maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'ignore'] })
      let at = 0
      for (const [p, id] of missing) { const end = out.indexOf(10, at); const n = Number(out.subarray(at, end).toString().split(' ')[2]); seen[`${id}${posix.extname(p)}`] = digest(p, n > 400_000 ? '' : out.subarray(end + 1, end + 1 + n).toString('utf8')); at = end + 2 + n }
    }
    const files = new Map(list.map(([p, id]) => [p, seen[`${id}${posix.extname(p)}`]]))
    const before = past.slice(i + 1)
    const got = rank(x.subject, { files, commits: before }).slice(0, size).map((r) => r.path)
    const usual = Object.entries(tally(before.flatMap((y) => y.files).filter((p) => there.has(p)))).sort((a, b) => b[1] - a[1]).slice(0, size).map(([p]) => p)
    const share = (l) => answer.filter((p) => l.includes(p)).length / answer.length
    rows.push({ commit: x.commit, subject: x.subject, of: list.length, answer: answer.length, found: share(got), usual: share(usual), missed: answer.filter((p) => !got.includes(p)) })
  }
  return rows
}
const percent = (n) => `${Math.round(100 * n)}%`
function measureText(rows, size, cwd) {
  const real = readLog('attempts', cwd).filter((a) => a.reading?.changed && daysSince(a.at) < 90)
  const mean = (list, k) => list.reduce((n, r) => n + r[k], 0) / list.length
  const lines = rows.length ? [
    `${rows.length} past commits, lists of ${size} files out of ${Math.round(mean(rows, 'of'))}:`,
    `  of the files that were changed, the list held ${percent(mean(rows, 'found'))}; the ${size} files that change most would have held ${percent(mean(rows, 'usual'))}`,
    `  at least one of them: ${percent(rows.filter((r) => r.found > 0).length / rows.length)} against ${percent(rows.filter((r) => r.usual > 0).length / rows.length)}`,
    ...rows.filter((r) => r.found === 0).slice(0, 4).map((r) => `  found nothing for ${r.commit} "${r.subject.slice(0, 70)}": ${r.missed.slice(0, 3).join(', ')}`),
    rows.length < 15 ? '  too few to say much' : '', mean(rows, 'found') <= mean(rows, 'usual') ? '  NO BETTER THAN THE SIMPLE GUESS here: name files yourself, with --files' : '',
  ] : ['no past commits to measure with: too few files, or none that changed one to twelve of them']
  if (real.length) lines.push(`${real.length} tasks since: of the files they changed, the list had named ${percent(real.reduce((n, a) => n + a.reading.hit / a.reading.changed, 0) / real.length)}`)
  return lines.filter(Boolean).join('\n')
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest)
  if (!command) throw new Error('context.mjs "<the task>", or: keep, known, forget, map, check')
  if (command === 'map') return map(cwd, c)
  if (command === 'keep') { const r = keep(JSON.parse(readFileSync(!o._[0] || o._[0] === '-' ? 0 : join(cwd, o._[0]), 'utf8')), cwd, c); return `kept as ${r.id}${r.replaced.length ? `, instead of ${r.replaced.join(', ')}` : ''}${r.against.length ? `. IT CONTRADICTS ${r.against.join(', ')}: find out which is right and forget the other` : ''}` }
  if (command === 'known') { const list = answers(cwd, o._.join(' '), c); return knownText(list.slice(0, 20)) || 'nothing was kept about that' }
  if (command === 'forget') return locked('answers', cwd, () => { const all = load('answers', {}, cwd); if (!all[o._[0]]) throw new Error(`no answer ${o._[0] ?? ''}`); delete all[o._[0]]; save('answers', all, cwd); return 'forgotten' })
  if (command === 'check') { const n = Number(o.commits ?? 40); if (!(n >= 1 && n <= 300)) throw new Error('--commits: 1 to 300'); const rows = measure({ cwd, c, commits: n }); const all = (k) => rows.reduce((s, r) => s + r[k], 0) / rows.length; if (rows.length) log('readings', { n: rows.length, found: all('found'), usual: all('usual'), worst: rows.filter((r) => !r.found).slice(0, 4).map((r) => r.commit) }, cwd); return o.json ? JSON.stringify(rows, null, 1) : measureText(rows, c.context.maxFiles, cwd) }
  const all = options(argv, { flags: ['json'] })
  const chars = Number(all.chars ?? c.context.maxChars)
  if (!(chars >= 1000)) throw new Error('--chars: 1000 or more')
  const r = reading(all._.join(' '), { cwd, c, chars, seeds: (all.files ?? '').split(',').map((f) => f.trim()).filter(Boolean) })
  return all.json ? JSON.stringify(r, null, 1) : readingText(r)
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
