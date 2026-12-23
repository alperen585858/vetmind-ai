#!/usr/bin/env node
// What keeps going wrong here, and did the last remedy help? Reads the recorded runs, rejected reviews and
// git history. It proposes; a lesson is added with memory.mjs, a gate only by a person's decision.
//   node .ai-kit/learn.mjs            repeated failures with evidence and a proposal
//   node .ai-kit/learn.mjs --effect   for every lesson with "stops": failures before and after it
import { isMain, isTest } from './lib.mjs'
import { redact } from './integrity.mjs'
import { lessons } from './memory.mjs'
import { history } from './quality.mjs'
import { suspicious } from './run.mjs'
import { cli, options, readLog, shortId } from './state.mjs'

const FAILURE = /\b(error|exception|fail(ed|ure)?|not ok|assert\w*|cannot|missing|undefined|expected)\b|\w+Error\b|✖|✗/i
/** The same failure twice gives the same text: without numbers, times, ids and folders of one run. */
export const signature = (check, output) => {
  const lines = output.replace(/\x1b\[[\d;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean)
  const first = lines.find((l) => FAILURE.test(suspicious(l.replace(/^\d+: /, '')))) ?? lines.at(-1) ?? 'no output'
  return `${check}: ${redact(first).replace(/(\/[\w.@-]+)+\/(?=[\w.-]+)/g, '').replace(/\b[0-9a-f]{7,}\b/gi, '#').replace(/\d+(\.\d+)?/g, '#').slice(0, 140)}`
}
/** Repetition counts per content and branch: ten runs of the same broken state are one failure. */
export function repeated(runs) {
  const groups = new Map()
  for (const r of runs.filter((x) => x.failed && x.signature)) {
    const g = groups.get(r.signature) ?? groups.set(r.signature, { signature: r.signature, contents: new Set(), branches: new Set(), dates: new Set(), files: {}, last: r.at }).get(r.signature)
    g.contents.add(r.id); g.branches.add(r.branch); g.dates.add(r.at.slice(0, 10)); g.last = r.at
    for (const f of r.files ?? []) g.files[f] = (g.files[f] ?? 0) + 1
  }
  return [...groups.values()].filter((g) => g.contents.size > 1).map((g) => ({ ...g, times: g.contents.size, tasks: g.branches.size, days: g.dates.size, files: Object.entries(g.files).filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f]) => f) })).sort((a, b) => b.tasks - a.tasks || b.times - a.times)
}
export function effect(list, runs) {
  return list.filter((l) => l.stops).map((l) => {
    const same = runs.filter((r) => r.signature?.includes(l.stops))
    const before = new Set(same.filter((r) => r.at.slice(0, 10) < l.added).map((r) => r.id)).size
    const after = new Set(same.filter((r) => r.at.slice(0, 10) > l.added).map((r) => r.id)).size
    const runsAfter = new Set(runs.filter((r) => r.at.slice(0, 10) > l.added).map((r) => r.id)).size
    const word = !before ? 'was never seen before it' : runsAfter < 5 ? 'too early to say' : after === 0 ? 'stopped' : after < before ? 'less often' : 'DID NOT HELP: make it a check, or drop it'
    return { id: l.id, lesson: l.lesson, before, after, runsAfter, word }
  })
}
/** @returns proposals {id, kind, what, evidence, proposal, files} */
export function proposals({ runs, audits, commits, known }) {
  const out = []
  const add = (kind, what, evidence, proposal, files = []) => out.push({ id: shortId(`${kind}\0${what}`), kind, what, evidence, proposal, files })
  for (const g of repeated(runs)) {
    if (known.some((l) => l.stops && g.signature.includes(l.stops))) continue
    add('repeated failure', g.signature, `${g.times} different states on ${g.tasks} branch(es), last ${g.last.slice(0, 10)}`,
      g.tasks >= 3 ? 'a check that fails earlier: a quick check in .ai-kit/config.json, or a test next to the cause' : `find the cause, then: memory.mjs add "<what prevents it>" --when "${g.files.join(', ') || '<paths>'}" --why "<cause>" --stops "${g.signature.slice(0, 60)}"`, g.files)
  }
  const flaky = new Map()
  for (const r of runs.filter((x) => x.failed)) if (runs.some((o) => o.id === r.id && o.at > r.at && !o.failed && o.steps?.some((s) => s.name === r.failed))) flaky.set(r.failed, (flaky.get(r.failed) ?? 0) + 1)
  for (const [name, n] of flaky) add('unstable check', `${name} failed and then passed on the same code`, `${n} time(s)`, 'find what it depends on (time, order, network); a check that contradicts itself teaches people to ignore it')
  const rejected = audits.filter((a) => a.verdict === 'REJECT')
  const themes = new Map()
  for (const a of rejected) for (const f of a.findings ?? []) { const file = /([\w./-]+\.\w+):\d+/.exec(f)?.[1]; if (file) themes.set(file, [...(themes.get(file) ?? []), f]) }
  for (const [file, list] of themes) if (list.length > 1) add('repeated review finding', `reviews rejected ${file} ${list.length} times`, list.slice(0, 2).map((f) => f.slice(0, 120)).join(' | '), 'what these findings have in common belongs in a lesson or a path-scoped rule', [file])
  // A repair of a repair: the first one did not reach the cause.
  const repairs = new Map()
  for (const x of commits.filter((y) => y.repair)) for (const f of x.files.filter((p) => !/\.(md|json|lock)$/.test(p) && !isTest(p))) repairs.set(f, [...(repairs.get(f) ?? []), `${x.commit} ${x.subject}`])
  for (const [file, list] of [...repairs].filter(([, l]) => l.length >= 3).sort((a, b) => b[1].length - a[1].length).slice(0, 5)) add('repaired again and again', `${file}: ${list.length} repairs`, list.slice(0, 3).join(' | '), 'read these commits together: is there one cause behind them?', [file])
  return out
}
/** The same kind of failure in several handed-out steps lies in how they are handed out, not in one agent. */
export function sharing(pieces) {
  const failed = pieces.slice(-40).filter((x) => x.result === 'failed')
  const word = { check: 'steps are larger than their words, or lack context', scope: 'the files of a step were not known when it was written', blocked: 'the words leave out what the agent needs', combination: 'steps that need each other were taken for independent', conflict: 'steps that need each other were taken for independent', answer: 'the question was too open', environment: 'a separate checkout lacks something this project needs', nothing: 'the words were not clear' }
  return Object.entries(word).flatMap(([type, what]) => { const same = failed.filter((x) => x.type === type); const plans = new Set(same.map((x) => x.plan)).size; return plans > 1 ? [`${what}: ${same.length} handed-out steps in ${plans} plans failed by "${type}"`] : [] })
}
export const gather = (until) => ({ runs: readLog('runs'), audits: readLog('audits'), commits: history(undefined, undefined, until), known: lessons() })
if (isMain(import.meta.url)) cli((argv) => {
  const o = options(argv, { flags: ['effect', 'json'] })
  const data = gather()
  if (o.effect) return effect(data.known, data.runs).map((e) => `${e.id}: ${e.before} before, ${e.after} after (${e.runsAfter} states checked since): ${e.word}\n  ${e.lesson}`).join('\n') || 'no lesson names the failure it stops (--stops)'
  const list = proposals(data)
  if (o.json) return JSON.stringify(list, null, 1)
  const shared = sharing(readLog('pieces')).map((x) => `shared work: ${x}`)
  return [...shared, ...list.map((p) => `${p.id}  ${p.kind}: ${p.what}\n  evidence: ${p.evidence}\n  proposal: ${p.proposal}`)].join('\n') || `nothing repeats in ${data.runs.length} recorded runs and ${data.commits.length} commits`
})
