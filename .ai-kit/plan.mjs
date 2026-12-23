#!/usr/bin/env node
// A plan whose steps are done when their check passes, not when somebody says so. One per branch; it
// survives compaction and a new session.
//   node .ai-kit/plan.mjs set plan.json     {goal, criteria: [{text, check | manual}], steps: [{id, do, files, check | manual, after}], assumptions, notDoing}
//                                          a step may also say: effort 1-5, role, uses ["database", "browser"], needs (what one has to know), deliverable
//                                          the plan: urgency low|normal|high, what shorter time is worth in tokens
//   node .ai-kit/plan.mjs next              the step whose turn it is, with what history says about its files
//   node .ai-kit/plan.mjs done <step>       runs its check
//   node .ai-kit/plan.mjs revise plan.json --why "..."     a changed plan; finished steps stay finished
//   node .ai-kit/plan.mjs finish            runs every criterion
//   node .ai-kit/plan.mjs show | drop
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ROOT, config, globPattern, isMain } from './lib.mjs'
import { tree } from './docs.mjs'
import { openIn } from './evaluate.mjs'
import { line, lessons, relevant } from './memory.mjs'
import { about, history, quality } from './quality.mjs'
import { alike } from './reason.mjs'
import { ROLES, readsOnly } from './roles.mjs'
import { condense } from './run.mjs'
import { cli, currentBranch, load, locked, log, options, runCheck, save, slug } from './state.mjs'
import { URGENCY, added, cancelAll, facts, organise, outOf, schedule, summary } from './team.mjs'
import { forgetAgents } from './limits.mjs'

/** What makes a plan impossible to follow or to judge. */
export function problems(p, paths = null) {
  const out = []
  if (!p?.goal) out.push('no goal')
  if (p?.urgency !== undefined && !URGENCY.includes(p.urgency)) out.push(`urgency is one of ${URGENCY.join(', ')}: high when somebody is waiting for it`)
  if (!p?.criteria?.length) out.push('no criteria: how will the owner see that the goal is reached?')
  if (!p?.steps?.length) out.push('no steps')
  const ids = (p?.steps ?? []).map((s) => String(s.id))
  if (new Set(ids).size !== ids.length) out.push('two steps have the same id')
  for (const x of p?.criteria ?? []) if (!x.text || !(x.check || x.manual)) out.push(`criterion "${x.text ?? '?'}" needs a check command, or "manual" with what a person looks at`)
  for (const s of p?.steps ?? []) {
    if (!s.do || !(s.check || s.manual)) out.push(`step ${s.id} needs "do", and a check command or "manual"`)
    if (s.effort !== undefined && !(Number.isInteger(s.effort) && s.effort >= 1 && s.effort <= 5)) out.push(`step ${s.id}: effort is 1 to 5`)
    if (s.role !== undefined && !ROLES[s.role]) out.push(`step ${s.id}: role is one of ${Object.keys(ROLES).join(', ')}`)
    for (const k of ['files', 'after', 'uses']) if (s[k] !== undefined && !Array.isArray(s[k])) out.push(`step ${s.id}: "${k}" is a list`)
    for (const a of Array.isArray(s.after) ? s.after : []) if (!ids.includes(String(a))) out.push(`step ${s.id} waits for ${a}, which does not exist`)
    if (paths) for (const f of Array.isArray(s.files) ? s.files : []) if (!/^new:/.test(f) && !paths.some((q) => q === f || globPattern(f).test(q) || q.startsWith(`${f.replace(/\/$/, '')}/`))) out.push(`step ${s.id}: ${f} does not exist; write new:${f} if the step creates it`)
  }
  const asks = (p?.steps ?? []).filter((s) => s.do && !s.finished && Array.isArray(s.files ?? []) && readsOnly(s))
  asks.forEach((s, i) => asks.slice(i + 1).forEach((t) => { if (alike(s.do, t.do)) out.push(`steps ${s.id} and ${t.id} look for the same thing`) }))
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
export const ready = (p) => p.steps.filter((s) => !s.finished && s.work?.state !== 'out' && (s.after ?? []).every((a) => p.steps.find((x) => String(x.id) === String(a)).finished))
export const show = (p) => [
  `goal: ${p.goal}`,
  ...p.criteria.map((x) => `  criterion: ${x.text}  [${x.check ?? `look: ${x.manual}`}]`),
  ...(p.assumptions?.length ? [`assumed, not checked: ${p.assumptions.join('; ')}`] : []),
  ...(p.notDoing?.length ? [`not part of it: ${p.notDoing.join('; ')}`] : []),
  ...p.steps.map((s) => `[${s.finished ? 'x' : s.work?.state === 'out' ? '>' : ' '}] ${s.id}. ${s.do}${s.after?.length && !s.finished ? `  (after ${s.after.join(', ')})` : ''}`),
  ...(p.revisions.length ? [`revised ${p.revisions.length} time(s), last: ${p.revisions.at(-1)}`] : []),
].join('\n')

const mine = (p, cwd) => schedule(p, facts(cwd), p.team.agents).here?.id
export function main(argv, cwd = ROOT) {
  const [command, ...rest] = argv
  const o = options(rest)
  const name = `plans/${slug(currentBranch(cwd))}`
  const p = load(name, null, cwd)
  const repo = () => tree(cwd)
  if (command === 'set' || command === 'revise') {
    const next = JSON.parse(readFileSync(o._[0] && o._[0] !== '-' ? resolve(cwd, o._[0]) : 0, 'utf8'))
    return locked(name, cwd, () => {
      const p = load(name, null, cwd)
      if (command === 'set' && p) throw new Error('this branch has a plan: "revise" it, or "drop" it')
      if (command === 'revise' && (!p || !o.why)) throw new Error('revise needs an existing plan and --why: what turned out different')
      const bad = problems(next, repo().paths)
      if (bad.length) return { text: `the plan cannot be followed yet:\n${bad.map((b) => `- ${b}`).join('\n')}`, code: 1 }
      const lost = outOf(p).filter((id) => { const [a, b] = [p, next].map((q) => q.steps.find((x) => String(x.id) === String(id))); return !b || ['do', 'check', 'files'].some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])) })
      if (lost.length) throw new Error(`step ${lost.join(', ')} is with an agent and would change under it: node .ai-kit/team.mjs cancel first`)
      // Failed attempts stay with the step in other words too. A finished step stays finished only while it still asks for the same thing.
      for (const s of next.steps) { const old = p?.steps.find((x) => String(x.id) === String(s.id)); const same = old && old.do === s.do && old.check === s.check; for (const k of ['finished', 'work', 'tries', 'here', 'result', 'handed', 'spent', 'failed']) if (same && old[k]) s[k] = old[k]; else delete s[k]; for (const k of ['tries', 'here', 'spent']) if (old?.[k]) s[k] = old[k]; s.finished ??= null }
      // What a step cost stays with the plan, also when the step is gone.
      next.spent = added([p?.spent, ...(p?.steps ?? []).filter((x) => !next.steps.some((y) => String(y.id) === String(x.id))).map((x) => x.spent)])
      next.revisions = [...(p?.revisions ?? []), ...(o.why ? [o.why] : [])]
      next.started = p?.started ?? new Date().toISOString()
      if (!p && !load('autopilot', null, cwd)) forgetAgents(cwd)
      const said = organise(next, cwd)
      save(name, next, cwd)
      const open = openIn([...next.criteria, ...next.steps.map((s) => ({ text: `step ${s.id}`, check: s.check, manual: s.manual }))]).filter((x) => /proves nothing/.test(x))
      return `${show(next)}\n${said}${open.length ? `\nWeak checks, they pass for a wrong result too:\n${open.map((x) => `- ${x}`).join('\n')}` : ''}`
    })
  }
  if (!p) throw new Error('this branch has no plan; write one and "set" it')
  if (command === 'show') return show(p)
  if (command === 'drop') { const kept = cancelAll(name, 'the plan was dropped', cwd); save(name, null, cwd); return `dropped${kept.length ? `; the work of its agents is kept as ${kept.join(', ')}` : ''}` }
  if (command === 'next') {
    const open = ready(p)
    if (!open.length) return p.steps.every((s) => s.finished) ? 'every step is done: "finish" checks the criteria' : outOf(p).length ? `the rest waits for ${outOf(p).join(', ')}, which agents have: node .ai-kit/team.mjs next` : 'nothing can start'
    const s = (p.team?.agents && open.find((x) => x.id === mine(p, cwd))) || open[0]
    const files = (s.files ?? []).map((f) => f.replace(/^new:/, ''))
    const q = files.length ? quality(repo(), history(cwd)) : null
    return [
      `step ${s.id}: ${s.do}`, files.length ? `files: ${files.join(', ')}` : '', `done when: ${s.check ?? s.manual}`,
      ...files.filter((f) => q.hot.some((h) => h.path === f) || q.coupled.some((x) => x.a === f || x.b === f)).map((f) => about(f, q)),
      ...relevant(lessons(cwd), { files, text: `${s.do} ${p.goal}`, c: config() }).map((l) => `lesson ${line(l)}`),
      p.team?.agents ? 'what can be handed out meanwhile: node .ai-kit/team.mjs next' : '',
    ].filter(Boolean).join('\n')
  }
  if (command === 'done') {
    const find = (q) => q?.steps.find((x) => String(x.id) === o._[0])
    // The check takes its time, and agents hand in meanwhile: only this step is written, into the plan as it is then.
    const mark = (work) => locked(name, cwd, () => { const q = load(name, null, cwd); const t = find(q); if (!t) throw new Error('the plan was changed meanwhile'); work(t); save(name, q, cwd); return q })
    const s = find(p)
    if (!s) throw new Error(`no step ${o._[0] ?? ''}`)
    if (!ready(p).includes(s)) throw new Error(s.finished ? 'already done' : s.work?.state === 'out' ? `step ${s.id} is with an agent: node .ai-kit/team.mjs collect ${s.id} -` : `step ${s.id} waits for ${s.after.join(', ')}`)
    if (s.check) {
      const r = runCheck(s.check, { cwd })
      if (!r.ok) { s.failed = (s.failed ?? 0) + 1; mark((t) => { t.failed = (t.failed ?? 0) + 1 }); return { text: `step ${s.id} is not done: ${s.check}\n${condense(r.output, false).text}${s.failed >= 3 ? '\nThird failure: the step or an assumption is wrong. Revise the plan instead of trying again.' : ''}`, code: 1 } }
    } else if (!o.seen) throw new Error(`step ${s.id} has no command. Look at: ${s.manual}. Then: done ${s.id} --seen "<what you saw>"`)
    return show(mark((t) => { t.finished = new Date().toISOString(); if (o.seen) t.seen = o.seen }))
  }
  if (command === 'finish') {
    const open = p.steps.filter((s) => !s.finished)
    if (open.length) return { text: `not finished: ${open.map((s) => s.id).join(', ')}`, code: 1 }
    const results = p.criteria.map((x) => ({ ...x, result: x.check ? runCheck(x.check, { cwd }) : null }))
    const failed = results.filter((x) => x.result && !x.result.ok)
    const text = results.map((x) => `${x.result ? (x.result.ok ? 'PASS' : 'FAIL') : 'LOOK'}  ${x.text}${x.result ? '' : `: ${x.manual}`}${x.result && !x.result.ok ? `\n${condense(x.result.output, false).text}` : ''}`).join('\n')
    if (failed.length) return { text: `${text}\nThe steps are done and the goal is not reached: a step is missing.`, code: 1 }
    log('plans', { goal: p.goal, branch: currentBranch(cwd), steps: p.steps.length, revisions: p.revisions.length, why: p.revisions, retries: p.steps.reduce((n, s) => n + (s.failed ?? 0), 0), team: summary(p) }, cwd)
    save(name, null, cwd)
    return `${text}\nfinished; ${p.revisions.length} revision(s)${results.some((x) => !x.result) ? '. LOOK lines are for a person: report them as not checked' : ''}`
  }
  throw new Error('commands: set, next, done, revise, finish, show, drop')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
