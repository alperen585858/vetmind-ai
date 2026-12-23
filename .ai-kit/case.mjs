#!/usr/bin/env node
// The record of a hard question: rival explanations, what each predicts, and the evidence. It survives
// compaction, and it does not accept a conclusion that nobody tried to disprove.
//   node .ai-kit/case.mjs open "Why are totals off by one day?"
//   node .ai-kit/case.mjs claim "The server uses UTC" --predicts "wrong only after 22:00" [--by advisor-1]
//   node .ai-kit/case.mjs evidence 1 for|against "totals split at 00:00 UTC" --source src/report.py:40
//   node .ai-kit/case.mjs view advisor-1 2 [--why "..."]      which claim an independent reader believes
//   node .ai-kit/case.mjs decide 1 --confidence low|medium|high [--why "..."]
//   node .ai-kit/case.mjs show | list
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, isMain } from './lib.mjs'
import { cli, load, log, options, save, shortId } from './state.mjs'

/** A cited line has to exist; anything that is not file:line is kept as a description of where it was seen. */
export function badSource(source, root = ROOT) {
  const m = /^([\w@./[\]-]+\.\w+):(\d+)(?:-(\d+))?$/.exec(source ?? '')
  if (!source) return 'evidence needs --source: file:line, or the command that showed it'
  if (!m) return null
  if (!existsSync(join(root, m[1]))) return `${m[1]} does not exist`
  const lines = readFileSync(join(root, m[1]), 'utf8').replace(/\n$/, '').split('\n').length
  const [from, to] = [Number(m[2]), Number(m[3] ?? m[2])]
  if (from < 1 || from > lines) return `${m[1]} has no line ${from}`
  return to < from || to > lines ? `${m[1]} has no lines ${from}-${to}` : null
}
const of = (c, n, side) => c.evidence.filter((e) => e.claim === n && (!side || e.side === side))

/** What is still missing before `n` may be called the answer. Empty: it may. */
export function gaps(c, n, { confidence = 'medium', why } = {}) {
  const out = []
  if (!c.claims.some((x) => x.n === n)) return [`there is no claim ${n}`]
  if (c.claims.length < 2) out.push('only one explanation was considered; name the strongest rival')
  if (!of(c, n, 'for').length) out.push(`claim ${n} has no evidence for it`)
  if (of(c, n, 'against').length && !why) out.push(`claim ${n} has evidence against it; explain that with --why`)
  for (const r of c.claims.filter((x) => x.n !== n)) if (!of(c, r.n).length) out.push(`claim ${r.n} was never tested: ${r.predicts}`)
  if (confidence === 'high') {
    if (new Set(of(c, n, 'for').map((e) => e.source)).size < 2) out.push('high confidence needs two separate sources')
    for (const r of c.claims.filter((x) => x.n !== n)) if (of(c, r.n).length && !of(c, r.n, 'against').length) out.push(`high confidence needs evidence against claim ${r.n}`)
  }
  const others = c.views.filter((v) => v.claim !== n)
  if (others.length > c.views.length / 2 && !why) out.push(`${others.map((v) => v.by).join(', ')} believe another claim; answer their reason with --why`)
  return out
}
/** The claims nobody has tested come first: they are the cheapest way to be wrong. */
export function show(c) {
  const lines = [`case ${c.id}: ${c.question}`]
  for (const x of c.claims) {
    lines.push(`${x.n}. ${x.text}${x.by ? ` (${x.by})` : ''}\n   predicts: ${x.predicts}`)
    for (const e of of(c, x.n)) lines.push(`   ${e.side === 'for' ? '+' : '-'} ${e.text}  [${e.source}]`)
  }
  for (const v of c.views) lines.push(`${v.by} believes ${v.claim}${v.why ? `: ${v.why}` : ''}`)
  const untested = c.claims.filter((x) => !of(c, x.n).length)
  if (c.decision) lines.push(`decided: claim ${c.decision.claim}, confidence ${c.decision.confidence}${c.decision.why ? ` - ${c.decision.why}` : ''}`)
  else if (c.claims.length < 2) lines.push('next: name a rival explanation with a different prediction')
  else if (untested.length) lines.push(`next: test what tells them apart - ${untested.map((x) => `claim ${x.n}: ${x.predicts}`).join('; ')}`)
  else lines.push('next: decide, or look for what would disprove the leading claim')
  return lines.join('\n')
}

export function main(argv, root = ROOT) {
  const [command, ...rest] = argv
  const o = options(rest)
  const all = load('cases', { current: null, cases: {} }, root)
  const c = all.cases[o.case ?? all.current]
  const keep = () => { save('cases', all, root); return show(all.cases[o.case ?? all.current]) }
  if (command === 'open') {
    const question = o._.join(' ')
    if (!question) throw new Error('what is the question?')
    const id = shortId(`${question}${Date.now()}`)
    all.cases[id] = { id, question, at: new Date().toISOString(), claims: [], evidence: [], views: [] }
    all.current = id
    // By age, not by place: an id of digits only stands first in an object.
    const others = Object.values(all.cases).filter((x) => x.id !== id).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    for (const old of others.slice(0, Math.max(0, others.length - 49))) delete all.cases[old.id]
    return keep()
  }
  if (command === 'list') return Object.values(all.cases).map((x) => `${x.id}  ${x.decision ? 'decided' : 'open'}  ${x.question}`).join('\n') || 'no cases'
  if (!c) throw new Error('no open case; start with: case.mjs open "<question>"')
  if (command === 'show') return show(c)
  if (c.decision) throw new Error(`case ${c.id} is decided; open a new one`)
  if (command === 'claim') {
    if (!o._.length || !o.predicts) throw new Error('a claim needs --predicts: what would be seen if it is true, and not otherwise')
    c.claims.push({ n: c.claims.length + 1, text: o._.join(' '), predicts: o.predicts, by: o.by })
    return keep()
  }
  if (command === 'evidence') {
    const [n, side, ...text] = o._
    const bad = badSource(o.source, root)
    if (!c.claims.some((x) => x.n === Number(n)) || !['for', 'against'].includes(side) || !text.length) throw new Error('usage: evidence <claim> for|against "<what was seen>" --source <file:line or command>')
    if (bad) throw new Error(bad)
    c.evidence.push({ claim: Number(n), side, text: text.join(' '), source: o.source })
    return keep()
  }
  if (command === 'view') {
    const [by, n] = o._
    if (!by || !c.claims.some((x) => x.n === Number(n))) throw new Error('usage: view <name> <claim> [--why "..."]')
    c.views = [...c.views.filter((v) => v.by !== by), { by, claim: Number(n), why: o.why }]
    return keep()
  }
  if (command === 'decide') {
    const n = Number(o._[0])
    const confidence = o.confidence
    if (!['low', 'medium', 'high'].includes(confidence)) throw new Error('--confidence is low, medium or high')
    // A guess may be recorded as a guess; only more than that needs to be earned.
    const missing = gaps(c, n, { confidence, why: o.why }).filter((g) => confidence !== 'low' || g.startsWith('there is no'))
    if (missing.length) return { text: `not decided:\n${missing.map((m) => `- ${m}`).join('\n')}`, code: 1 }
    c.decision = { claim: n, confidence, why: o.why, at: new Date().toISOString() }
    log('decisions', { case: c.id, confidence, claims: c.claims.length, evidence: c.evidence.length, views: c.views.length }, root)
    return keep()
  }
  throw new Error('commands: open, claim, evidence, view, decide, show, list')
}
if (isMain(import.meta.url)) cli(main)
