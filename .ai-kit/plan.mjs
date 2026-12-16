#!/usr/bin/env node
// A plan whose steps are done when their check passes, not when somebody says so. One per branch; it
// survives compaction and a new session.
//   node .ai-kit/plan.mjs set plan.json     {goal, criteria: [{text, check | manual}], steps: [{id, do, files, check | manual, after}], assumptions, notDoing}
//   node .ai-kit/plan.mjs next              the step whose turn it is, with what history says about its files
//   node .ai-kit/plan.mjs done <step>       runs its check
//   node .ai-kit/plan.mjs revise plan.json --why "..."     a changed plan; finished steps stay finished
//   node .ai-kit/plan.mjs finish            runs every criterion
//   node .ai-kit/plan.mjs show | drop
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ROOT, config, globPattern, isMain } from './lib.mjs'
import { tree } from './docs.mjs'
import { line, lessons, relevant } from './memory.mjs'
import { about, history, quality } from './quality.mjs'
import { condense } from './run.mjs'
import { cli, currentBranch, load, log, options, runCheck, save, slug } from './state.mjs'

/** What makes a plan impossible to follow or to judge. */
export function problems(p, paths = null) {
  const out = []
  if (!p?.goal) out.push('no goal')
  if (!p?.criteria?.length) out.push('no criteria: how will the owner see that the goal is reached?')
  if (!p?.steps?.length) out.push('no steps')
  const ids = (p?.steps ?? []).map((s) => String(s.id))
  if (new Set(ids).size !== ids.length) out.push('two steps have the same id')
  for (const x of p?.criteria ?? []) if (!x.text || !(x.check || x.manual)) out.push(`criterion "${x.text ?? '?'}" needs a check command, or "manual" with what a person looks at`)
  for (const s of p?.steps ?? []) {
    if (!s.do || !(s.check || s.manual)) out.push(`step ${s.id} needs "do", and a check command or "manual"`)
    for (const a of s.after ?? []) if (!ids.includes(String(a))) out.push(`step ${s.id} waits for ${a}, which does not exist`)
    if (paths) for (const f of s.files ?? []) if (!/^new:/.test(f) && !paths.some((q) => q === f || globPattern(f).test(q) || q.startsWith(`${f.replace(/\/$/, '')}/`))) out.push(`step ${s.id}: ${f} does not exist; write new:${f} if the step creates it`)
  }
  const state = {}
  const circle = (id) => {
    if (state[id]) return state[id] === 'open'
    state[id] = 'open'
    const hit = (p.steps.find((s) => String(s.id) === id)?.after ?? []).some((a) => ids.includes(String(a)) && circle(String(a)))
    state[id] = 'closed'
    return hit
  }
  if (!out.length && ids.some((id) => circle(id))) out.push('steps wait for each other in a circle')
  return out
}
export const ready = (p) => p.steps.filter((s) => !s.finished && (s.after ?? []).every((a) => p.steps.find((x) => String(x.id) === String(a)).finished))
export const show = (p) => [
  `goal: ${p.goal}`,
  ...p.criteria.map((x) => `  criterion: ${x.text}  [${x.check ?? `look: ${x.manual}`}]`),
  ...(p.assumptions?.length ? [`assumed, not checked: ${p.assumptions.join('; ')}`] : []),
  ...(p.notDoing?.length ? [`not part of it: ${p.notDoing.join('; ')}`] : []),
  ...p.steps.map((s) => `[${s.finished ? 'x' : ' '}] ${s.id}. ${s.do}${s.after?.length && !s.finished ? `  (after ${s.after.join(', ')})` : ''}`),
  ...(p.revisions.length ? [`revised ${p.revisions.length} time(s), last: ${p.revisions.at(-1)}`] : []),
].join('\n')

export function main(argv, cwd = ROOT) {
  const [command, ...rest] = argv
  const o = options(rest)
  const name = `plans/${slug(currentBranch(cwd))}`
  const p = load(name, null, cwd)
  const repo = () => tree(cwd)
  if (command === 'set' || command === 'revise') {
    if (command === 'set' && p) throw new Error('this branch has a plan: "revise" it, or "drop" it')
    if (command === 'revise' && (!p || !o.why)) throw new Error('revise needs an existing plan and --why: what turned out different')
    const next = JSON.parse(readFileSync(o._[0] && o._[0] !== '-' ? resolve(cwd, o._[0]) : 0, 'utf8'))
    const bad = problems(next, repo().paths)
    if (bad.length) return { text: `the plan cannot be followed yet:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
    // A finished step stays finished only while it still asks for the same thing.
    for (const s of next.steps) { const old = p?.steps.find((x) => String(x.id) === String(s.id)); s.finished = old?.finished && old.do === s.do && old.check === s.check ? old.finished : null }
    next.revisions = [...(p?.revisions ?? []), ...(o.why ? [o.why] : [])]
    next.started = p?.started ?? new Date().toISOString()
    save(name, next, cwd)
    return show(next)
  }
  if (!p) throw new Error('this branch has no plan; write one and "set" it')
  if (command === 'show') return show(p)
  if (command === 'drop') { save(name, null, cwd); return 'dropped' }
  if (command === 'next') {
    const open = ready(p)
    if (!open.length) return p.steps.every((s) => s.finished) ? 'every step is done: "finish" checks the criteria' : 'nothing can start'
    const s = open[0]
    const files = (s.files ?? []).map((f) => f.replace(/^new:/, ''))
    const q = files.length ? quality(repo(), history(cwd)) : null
    return [
      `step ${s.id}: ${s.do}`, files.length ? `files: ${files.join(', ')}` : '', `done when: ${s.check ?? s.manual}`,
      ...files.filter((f) => q.hot.some((h) => h.path === f) || q.coupled.some((x) => x.a === f || x.b === f)).map((f) => about(f, q)),
      ...relevant(lessons(cwd), { files, text: `${s.do} ${p.goal}`, c: config() }).map((l) => `lesson ${line(l)}`),
      open.length > 1 ? `could run at the same time: ${open.slice(1).map((x) => x.id).join(', ')}` : '',
    ].filter(Boolean).join('\n')
  }
  if (command === 'done') {
    const s = p.steps.find((x) => String(x.id) === o._[0])
    if (!s) throw new Error(`no step ${o._[0] ?? ''}`)
    if (!ready(p).includes(s)) throw new Error(s.finished ? 'already done' : `step ${s.id} waits for ${s.after.join(', ')}`)
    if (s.check) {
      const r = runCheck(s.check, { cwd })
      if (!r.ok) { s.failed = (s.failed ?? 0) + 1; save(name, p, cwd); return { text: `step ${s.id} is not done: ${s.check}\n${condense(r.output, false).text}${s.failed >= 3 ? '\nThird failure: the step or an assumption is wrong. Revise the plan instead of trying again.' : ''}`, code: 1 } }
    } else if (!o.seen) throw new Error(`step ${s.id} has no command. Look at: ${s.manual}. Then: done ${s.id} --seen "<what you saw>"`)
    s.finished = new Date().toISOString()
    if (o.seen) s.seen = o.seen
    save(name, p, cwd)
    return show(p)
  }
  if (command === 'finish') {
    const open = p.steps.filter((s) => !s.finished)
    if (open.length) return { text: `not finished: ${open.map((s) => s.id).join(', ')}`, code: 1 }
    const results = p.criteria.map((x) => ({ ...x, result: x.check ? runCheck(x.check, { cwd }) : null }))
    const failed = results.filter((x) => x.result && !x.result.ok)
    const text = results.map((x) => `${x.result ? (x.result.ok ? 'PASS' : 'FAIL') : 'LOOK'}  ${x.text}${x.result ? '' : `: ${x.manual}`}${x.result && !x.result.ok ? `\n${condense(x.result.output, false).text}` : ''}`).join('\n')
    if (failed.length) return { text: `${text}\nThe steps are done and the goal is not reached: a step is missing.`, code: 1 }
    log('plans', { goal: p.goal, steps: p.steps.length, revisions: p.revisions.length, why: p.revisions, retries: p.steps.reduce((n, s) => n + (s.failed ?? 0), 0) }, cwd)
    save(name, null, cwd)
    return `${text}\nfinished; ${p.revisions.length} revision(s)${results.some((x) => !x.result) ? '. LOOK lines are for a person: report them as not checked' : ''}`
  }
  throw new Error('commands: set, next, done, revise, finish, show, drop')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
