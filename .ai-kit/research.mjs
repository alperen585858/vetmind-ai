#!/usr/bin/env node
// What this way of working can do and cannot, as its records show it; the question that follows from a weakness; two
// or more explanations that compete; and a comparison of two versions by a measure neither of them can touch.
// It keeps its questions in the record of evolve.mjs, takes weaknesses from there, and puts what was learned into
// memory.mjs. It installs, merges and permits nothing: a supported change goes the usual way, through the review.
//   node .ai-kit/research.mjs                       where the cycle stands, and the one next step
//   node .ai-kit/research.mjs self [--json]         each ability: shown, weak, or only there; and what was foretold against what came
//   node .ai-kit/research.mjs gaps                  limitations of the way of working, with their evidence
//   node .ai-kit/research.mjs ask <gap> ["<question>"] [--benefit 1-5] [--uncertainty 1-5] [--cost 1-5]
//   node .ai-kit/research.mjs plan <question> [<file>]     explanations, measure and budget; without a file: the form
//   node .ai-kit/research.mjs try <question> <n> --at <commit>    the version of explanation n, on the cases for trying
//   node .ai-kit/research.mjs settle <question> <n>        once, on the cases held back: supported, rejected or no answer
//   node .ai-kit/research.mjs close <question> --learned "..." --when "src/**,kind:bug" | drop <question> --why "..."
//   node .ai-kit/research.mjs lineage               every change that was tried: from what, why, result, cost, what became of it
//   node .ai-kit/research.mjs trust                 what speaks against the measures themselves
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { FEW, lastOf, selfModel, selfText } from './abilities.mjs'
import { chance } from './compare.mjs'
import { look } from './evolve.mjs'
import { endedOf } from './improve.mjs'
import { ROOT, config, git, isMain, matches } from './lib.mjs'
import { forbidden, put } from './memory.mjs'
import { alike } from './reason.mjs'
import { cli, load, locked, options, readLog, save, shortId } from './state.mjs'
import { inCheckout } from './verify.mjs'

const text = (v) => typeof v === 'string' && v.trim().length > 0
const short = (t, n = 160) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const mean = (l) => l.reduce((n, x) => n + x, 0) / Math.max(1, l.length)
const round = (x) => Math.round(x * 1000) / 1000
const percent = (x) => `${Math.round(100 * x)}%`
const first = (a) => a.state === 'done' && a.tries?.length === 1

/* ---------- Where it falls short ---------- */

/** aside: about the measures. Those are the owner's, so such a gap is told and never researched together with a candidate. */
export function gaps(cwd = ROOT, c = config()) {
  const attempts = lastOf(readLog('attempts', cwd))
  const m = selfModel(cwd, c)
  const out = []
  const add = (key, what, evidence, n, more = {}) => out.push({ id: shortId(`gap\0${key}`), key, what: short(what, 300), evidence, n, ...more })
  const min = c.evolution.minTasks
  // A run that ends before its first task did nothing at all, so a second time is a pattern already.
  const dead = readLog('autopilot', cwd).filter((r) => !r.done && !r.blocked && !r.rejected && r.stop && r.mode !== 'discovery')
  if (dead.length >= 2) add('runs without a task', `${dead.length} runs ended before a task was finished, the last one because: ${short(dead.at(-1).stop, 140)}`, dead.map((r) => `run ${r.at}`), dead.length, { question: 'What stops a run before its first task, and can that be known before it starts?' })
  // A replay of past changes (context.mjs check). Subjects were written by whoever knew the answer, so real tasks are harder.
  const replay = readLog('readings', cwd).at(-1)
  if (replay?.n >= 15 && replay.found < 2 / 3) add('replayed reading lists', `for ${replay.n} past changes the reading list named ${percent(replay.found)} of the files that were changed; the files that change most would have been ${percent(replay.usual)}`, [`replay of ${replay.at.slice(0, 10)}`, ...replay.worst.map((x) => `commit ${x}`)], replay.n, { question: 'Which files does the reading list leave out, and what would have named them?' })
  for (const p of m.parts.filter((x) => x.standing === 'weak')) add(`ability ${p.id}`, `${p.name}: only ${p.hit} of ${p.n} ${p.what}`, [`${p.n} records`], p.n - p.hit, { question: `Why is it only ${p.hit} of ${p.n} ${p.what}, and which single change would raise that?` })
  for (const k of m.kinds.filter((x) => x.standing === 'weak')) add(`kind ${k.kind}`, `work of the kind "${k.kind}" succeeds at the first try in ${k.hit} of ${k.n}`, attempts.filter((a) => a.kind === k.kind && !first(a)).slice(-6).map((a) => `task ${a.id}`), k.n - k.hit, { question: `Which way of thinking makes "${k.kind}" succeed at the first try, compared with the present one?` })
  for (const g of m.calibration.sure.filter((x) => ['too sure', 'not sure enough'].includes(x.word))) add(`sure ${g.from}`, `estimates of ${percent(g.told)} came true in ${g.hit} of ${g.n}: ${g.word}`, [`${g.n} estimates`], g.n, { question: 'What had been left unchecked in the tasks whose outcome was foretold wrongly?' })
  if (['takes longer', 'takes less'].includes(m.calibration.time.word)) add('time', `half of ${m.calibration.time.n} tasks took more than ${percent(m.calibration.time.ratio)} of the expected time`, [`${m.calibration.time.n} tasks`], m.calibration.time.n, { question: 'Which part of the work do the estimates leave out?' })
  for (const o of look(cwd, c).filter((x) => !x.text && x.tasks >= min)) add(`weakness ${o.id}`, o.what, o.evidence.slice(0, 6), o.tasks, { evolve: o.id, question: `What causes this, and does the smallest change against it help: ${short(o.what, 120)}` })
  for (const w of distrust(cwd, c)) add(`measure ${w.key}`, w.what, w.evidence, w.n, { aside: true, question: w.ask })
  return out
}
/** What speaks against the measures themselves. Told to the owner, and changed by nobody else. */
export function distrust(cwd = ROOT, c = config()) {
  const out = []
  const add = (key, what, evidence, n, ask) => out.push({ key, what, evidence, n, ask })
  const tests = readLog('experiments', cwd)
  const open = tests.filter((e) => e.verdict === 'inconclusive')
  if (open.length >= 2 && open.length > tests.length / 2) add('no answers', `${open.length} of ${tests.length} experiments gave no answer: too few cases for the difference that was expected`, open.slice(-4).map((e) => `experiment ${e.id}`), open.length, 'How many cases does a difference of the expected size need?')
  const probed = endedOf(readLog('attempts', cwd)).filter((a) => a.probe?.tried >= 3)
  const blind = probed.filter((a) => a.probe.caught / a.probe.tried < 0.6)
  if (blind.length >= c.evolution.minTasks) add('blind checks', `in ${blind.length} of ${probed.length} tasks the checks let more than four in ten deliberate mistakes pass`, blind.slice(-6).map((a) => `task ${a.id}`), blind.length, 'Which kind of mistake do the checks not see?')
  const useful = lastOf(readLog('attempts', cwd)).filter((a) => a.large && a.state === 'done')
  const self = useful.filter((a) => a.useful?.seen && a.by)
  if (self.length >= FEW && self.length === useful.length) add('own praise', `all ${self.length} larger ideas were called useful by whoever built them`, self.slice(-6).map((a) => `task ${a.id}`), self.length, 'Does somebody who did not build them agree?')
  for (const q of Object.values(all(cwd))) {
    if (q.plan?.verdicts > 0 && q.plan.cases && q.plan.cases.held < 12) add(`few cases ${q.id}`, `question ${q.id} was settled on ${q.plan.cases.held} cases held back`, [`question ${q.id}`], 1, 'Does the answer hold on more cases?')
  }
  return out
}

/* ---------- Questions ---------- */

const all = (cwd) => load('evolution', {}, cwd).research ?? {}
const change = (cwd, work) => locked('evolution', cwd, () => { const s = load('evolution', {}, cwd); s.research ??= {}; const r = work(s.research, s); save('evolution', s, cwd); return r })
const RATED = ['benefit', 'uncertainty', 'cost']
/**
 * The order of the questions: what an answer would bring, times how little is known, by what it costs. Lowered by how
 * seldom questions of this place have led to anything so far. An order and no probability.
 */
export function worthOf(q, others = []) {
  const past = others.filter((x) => x.id !== q.id && x.state === 'closed' && x.gap.key.split(' ')[0] === q.gap.key.split(' ')[0])
  const luck = past.length ? (1 + past.filter((x) => x.hypotheses?.some((h) => h.state === 'supported')).length) / (1 + past.length) : 1
  return Math.round((10 * q.rated.benefit * q.rated.uncertainty * luck) / q.rated.cost) / 10
}
const OPEN = ['open', 'planned']
const openOnes = (cwd) => { const l = Object.values(all(cwd)); return l.filter((q) => OPEN.includes(q.state)).sort((a, b) => worthOf(b, l) - worthOf(a, l)) }

function ask(id, said, o, cwd, c) {
  const gap = gaps(cwd, c).find((g) => g.id === id)
  if (!gap) throw new Error(`no gap ${id ?? ''}: node .ai-kit/research.mjs gaps. A question needs a weakness that was seen; what only sounds interesting is no reason`)
  if (gap.aside) throw new Error('this is about a measure. Whoever researches changes no measure: tell the owner')
  const question = said || gap.question
  const no = forbidden(question, c); if (no.length) throw new Error(no.join('; '))
  const rated = Object.fromEntries(RATED.map((k) => [k, Number(o[k] ?? 3)]))
  for (const k of RATED) if (!(Number.isInteger(rated[k]) && rated[k] >= 1 && rated[k] <= 5)) throw new Error(`--${k} is 1 to 5`)
  return change(cwd, (qs) => {
    const same = Object.values(qs).find((q) => q.gap.key === gap.key && OPEN.includes(q.state))
    if (same) throw new Error(`question ${same.id} asks about this already: ${same.question}`)
    if (Object.values(qs).filter((q) => OPEN.includes(q.state)).length >= c.evolution.open) throw new Error(`${c.evolution.open} questions are open (evolution.open): close or drop one first`)
    const before = Object.values(qs).filter((q) => q.gap.key === gap.key)
    const at = new Date().toISOString()
    const q = { id: shortId(`${question}\0${at}`), at, question: short(question, 300), gap: { key: gap.key, what: gap.what, evidence: gap.evidence }, rated, state: 'open', hypotheses: [], spent: { minutes: 0, runs: 0 } }
    qs[q.id] = q
    // The oldest that are over make room; what they taught is a lesson by then.
    for (const x of Object.values(qs).filter((y) => !OPEN.includes(y.state)).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(c.evolution.max)) delete qs[x.id]
    return `${q.id}  ${q.question}\nbecause: ${gap.what}${before.length ? `\nasked before:\n${before.map((x) => `- ${x.id} ${x.state}: ${x.learned ?? x.why ?? x.question}`).join('\n')}` : ''}\nnode .ai-kit/research.mjs plan ${q.id}`
  })
}

/* ---------- Explanations and the measure ---------- */

const FORM = `{
  "hypotheses": [
    {"how": "the mechanism: what is changed, and why that would help", "because": "where that was seen: file:line, a task, a count",
     "expects": "what gets better, by about how much", "otherwise": "what else would explain the weakness if this is wrong",
     "regress": "what could get worse", "reject": "the result that would refute it", "sure": 60},
    {"how": "a mechanism that competes with it, not the same in other words", "...": "..."}
  ],
  "measure": {
    "script": "a committed file. It is called with the folder of a version and prints as its last line {\\"cases\\": {\\"<name>\\": <number, more is better>}}",
    "atLeast": 0.05,
    "worse": {"file": "a file of the version", "old": "exact text, once in it", "new": "a mistake that has to lower the result"}
  },
  "minutes": 20, "tries": 6
}`
const HYPOTHESIS = { how: 'what is changed, and why that would help', because: 'where that was seen', expects: 'what gets better, by about how much', otherwise: 'what else would explain the weakness', regress: 'what could get worse', reject: 'the result that would refute it' }
const commitOf = (ref, cwd) => { const sha = text(ref) && !ref.startsWith('-') ? git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd, allowFail: true }).trim() : ''; if (!sha) throw new Error(`no commit ${ref ?? ''}`); return sha }

/**
 * Stands between this script and the measure: the measure and all it started end with the budget, and also when this
 * script is interrupted or killed. A measure in an endless loop could not do that for itself.
 */
const WATCH = `
const { spawn } = require('node:child_process')
const [file, dir, ms] = process.argv.slice(1)
const parent = process.ppid
const child = spawn(process.execPath, [file, dir], { stdio: ['ignore', 'inherit', 'inherit'], detached: true })
const end = (code) => { if (child.pid > 0) try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') } process.exit(code) }
child.on('error', () => end(125))
child.on('exit', (code) => end(code ?? 1))
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => end(130))
setTimeout(() => end(124), Number(ms))
setInterval(() => { if (process.ppid !== parent) end(130) }, 200)
`
/**
 * Runs the measure on one version, in a checkout of its own. The script is taken from the commit in which it was
 * fixed, never from the version that is judged.
 */
function measure(q, commit, cwd, c, spoil = null) {
  const { script, fixed } = q.plan.measure
  const env = { ...process.env }
  delete env.CLAUDE_PROJECT_DIR
  const place = mkdtempSync(join(tmpdir(), 'ai-kit-measure-'))
  try {
    mkdirSync(join(place, 'fixed'))
    const file = join(place, 'fixed', basename(script))
    writeFileSync(file, git(['show', `${fixed}:${script}`], { cwd }))
    return inCheckout(commit, (dir) => {
      if (spoil) {
        const path = join(dir, spoil.file)
        const was = readFileSync(path, 'utf8')
        if (was.split(spoil.old).length !== 2) throw new Error(`measure.worse: "${short(spoil.old, 60)}" has to stand in ${spoil.file} exactly once`)
        writeFileSync(path, was.replace(spoil.old, () => spoil.new))
      }
      const left = Math.max(0.2, q.plan.minutes - q.spent.minutes)
      const began = Date.now()
      const r = spawnSync(process.execPath, ['-e', WATCH, file, dir, String(Math.ceil(left * 60_000))], { cwd: dir, env, encoding: 'utf8', maxBuffer: 1 << 26 })
      q.spent = { minutes: round(q.spent.minutes + (Date.now() - began) / 60_000), runs: q.spent.runs + 1 }
      let cases = null
      try { cases = JSON.parse((r.stdout ?? '').trim().split('\n').at(-1)).cases } catch { /* told below */ }
      const names = Object.keys(cases ?? {})
      if (r.status !== 0 || !names.length || names.some((k) => !Number.isFinite(cases[k]))) return { status: r.status === 124 ? `stopped after ${round(left)} minutes` : r.status ? `exit code ${r.status}` : 'no number for each case', error: short(`${r.error?.message ?? ''} ${r.stderr ?? ''} ${names.length ? 'a case without a number' : 'no cases were printed'}`, 300) }
      return { cases }
    }, { cwd, c })
  } finally { rmSync(place, { recursive: true, force: true }) }
}
/** Which cases are held back is decided by their names, so that nobody chooses them and a new case changes no old one. */
const heldBack = (q, name) => Number.parseInt(shortId(`${q.plan.salt}\0${name}`), 16) % 2 === 0
const part = (q, cases, held) => Object.fromEntries(Object.entries(cases).filter(([k]) => heldBack(q, k) === held))
/** b against a, case by case. A version that leaves out a case has not passed it. */
export function versus(a, b, { atLeast = 0.05, maxChance = 0.1, minPairs = 5 } = {}) {
  const names = Object.keys(a)
  const gone = names.filter((k) => !(k in b))
  const [x, y] = [names.map((k) => a[k]), names.map((k) => b[k] ?? 0)]
  const gain = mean(y) - mean(x)
  const by = names.length ? chance(y, x, true) : 1
  const lost = names.filter((k, i) => y[i] < x[i])
  const verdict = gone.length ? 'worse' : names.length < minPairs ? 'no answer' : by <= maxChance && gain >= atLeast - 1e-9 ? 'better' : by <= maxChance && gain < 0 ? 'worse' : 'no answer'
  return { from: round(mean(x)), to: round(mean(y)), gain: round(gain), n: names.length, won: names.filter((k, i) => y[i] > x[i]).length, lost: lost.length, lostIn: lost.slice(0, 5), chance: round(by), verdict, ...(gone.length ? { gone: gone.slice(0, 5) } : {}) }
}
/** What was fixed, in a few characters: "plan" prints them and "settle" checks them. It shows a change; it prevents none. */
const sealOf = (q) => createHash('sha256').update(JSON.stringify([q.plan.salt, q.plan.baseline, q.plan.measure, q.plan.minutes, q.plan.tries, q.plan.maxChance, q.plan.minPairs, q.plan.looks, q.hypotheses.map((h) => [h.n, h.how, h.reject, h.sure])])).digest('hex').slice(0, 12)
const sealed = (q) => { if (sealOf(q) !== q.plan.seal) throw new Error(`the plan of ${q.id} is not what was fixed as ${q.plan.seal}: drop the question. A version must not touch the records`) }
const against = (r) => `${r.from} -> ${r.to} on ${r.n} cases (better in ${r.won}, worse in ${r.lost}; by chance in ${Math.round(100 * r.chance)} of 100)${r.gone ? `; it left out ${r.gone.join(', ')}` : ''}`

function plan(q, file, cwd, c) {
  if (!file) return `${q.question}\nbecause: ${q.gap.what} (${q.gap.evidence.slice(0, 4).join(', ')})\n\nAt least two explanations that compete, one change each, so that the result says which one it was. The simplest that could work is one of them. For something a script cannot score, use node .ai-kit/experiment.mjs instead.\nWrite this and hand it in: node .ai-kit/research.mjs plan ${q.id} <file>\n${FORM}`
  if (q.state !== 'open') throw new Error(`the measure of ${q.id} is fixed. Another one is another question`)
  let d
  try { d = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { throw new Error(`${file}: ${e.message}`) }
  const bad = []
  const hs = Array.isArray(d.hypotheses) ? d.hypotheses : []
  if (hs.length < 2 || hs.length > 4) bad.push('hypotheses: two to four that compete. One alone is a wish')
  hs.forEach((h, i) => {
    for (const [k, what] of Object.entries(HYPOTHESIS)) if (!text(h?.[k])) bad.push(`hypothesis ${i + 1}, ${k}: ${what}`)
    if (!(h?.sure > 0 && h.sure < 100)) bad.push(`hypothesis ${i + 1}, sure: 1 to 99, how sure you are. It is held against the result`)
    for (const [j, p] of hs.slice(i + 1).entries()) if (text(h?.how) && text(p?.how) && alike(h.how, p.how)) bad.push(`hypotheses ${i + 1} and ${i + j + 2} are the same in other words`)
    const past = Object.values(all(cwd)).flatMap((x) => (x.id === q.id ? [] : x.hypotheses)).find((p) => p.state === 'rejected' && text(h?.how) && alike(p.how, h.how, 0.9))
    if (past && !text(h.different)) bad.push(`hypothesis ${i + 1} was rejected before (${past.result?.verdict ?? 'it brought nothing'}): "different" says what has changed`)
  })
  const m = d.measure ?? {}
  if (!text(m.script)) bad.push('measure.script: the file that measures')
  if (!(m.atLeast > 0)) bad.push('measure.atLeast: the smallest gain that would be worth a change')
  if (!text(m.worse?.file) || !text(m.worse?.old) || typeof m.worse?.new !== 'string' || /(^|\/)\.\.(\/|$)|^\//.test(m.worse?.file ?? '')) bad.push('measure.worse: a deliberate mistake that the measure has to notice')
  if (!(d.minutes > 0 && d.minutes <= c.autonomy.maxMinutes)) bad.push(`minutes: the budget for measuring, at most ${c.autonomy.maxMinutes}`)
  if (!(Number.isInteger(d.tries) && d.tries >= hs.length && d.tries <= 12)) bad.push('tries: how many versions may be measured, at most 12')
  const no = forbidden(JSON.stringify(hs), c); bad.push(...no)
  if (bad.length) throw new Error(bad.map((b) => `- ${b}`).join('\n'))
  const base = commitOf('HEAD', cwd)
  if (!git(['ls-tree', base, '--', m.script], { cwd }).trim()) throw new Error(`measure.script: ${m.script} is not committed. What measures has to be fixed before anything is tried`)
  // The same weakness keeps its cases held back when it is asked again, and every look at them counts, in whichever question.
  const looks = hs.length + Object.values(all(cwd)).filter((x) => x.id !== q.id && x.gap.key === q.gap.key).flatMap((x) => x.hypotheses).filter((h) => h.result).length
  q.plan = { salt: q.gap.key, looks, baseline: base, measure: { script: m.script, fixed: base, atLeast: m.atLeast, worse: { file: m.worse.file, old: m.worse.old, new: m.worse.new } }, minutes: d.minutes, tries: d.tries, maxChance: c.experiments.maxChance, minPairs: c.experiments.minPairs }
  // The measure is measured first: the same version twice, and one that is known to be worse.
  const [one, two] = [measure(q, base, cwd, c), measure(q, base, cwd, c)]
  if (one.error) throw new Error(`the measure does not work on the present version: ${one.error}`)
  if (JSON.stringify(one.cases) !== JSON.stringify(two.cases)) throw new Error('the measure gives the same version two different results: nothing can be told apart with it')
  const spoiled = measure(q, base, cwd, c, m.worse)
  const seen = spoiled.error ? null : versus(one.cases, spoiled.cases, { minPairs: 1 })
  if (seen && !(seen.gain < 0)) throw new Error(`the measure does not notice the deliberate mistake (${against(seen)}): it cannot tell good from bad`)
  const [dev, held] = [part(q, one.cases, false), part(q, one.cases, true)].map((x) => Object.keys(x).length)
  // n cases that all get better come up by chance once in 2 to the n. With fewer, no result could ever be clear enough.
  const enough = Math.max(q.plan.minPairs, Math.ceil(Math.log2(looks / q.plan.maxChance)))
  if (dev < q.plan.minPairs || held < enough) throw new Error(`${dev} cases for trying and ${held} held back: it needs ${q.plan.minPairs} and ${enough}`)
  q.plan.cases = { all: dev + held, held }
  q.plan.start = part(q, one.cases, false)
  q.hypotheses = hs.map((h, i) => ({ n: i + 1, ...Object.fromEntries([...Object.keys(HYPOTHESIS), ...(text(h.different) ? ['different'] : [])].map((k) => [k, short(h[k], 300)])), sure: h.sure, state: 'open', tried: [] }))
  q.state = 'planned'
  q.plan.seal = sealOf(q)
  return `fixed for ${q.id} as ${q.plan.seal}: ${m.script} as in ${base.slice(0, 8)}; ${dev} cases for trying, ${held} held back until "settle". The same version twice: equal. The deliberate mistake: ${seen ? against(seen) : 'the measure fails on it'}.\nBuild each explanation as one commit on a branch of its own, from ${base.slice(0, 8)}, then: node .ai-kit/research.mjs try ${q.id} <n> --at <commit>`
}
const hypothesis = (q, n) => { if (q.state !== 'planned') throw new Error(`${q.id} is ${q.state}${q.state === 'open' ? ': "plan" comes first' : ''}`); const h = q.hypotheses.find((x) => x.n === Number(n)); if (!h) throw new Error(`no explanation ${n ?? ''}: 1 to ${q.hypotheses.length}`); if (h.state !== 'open') throw new Error(`explanation ${h.n} is ${h.state}. Its result stands`); return h }
const over = (q) => (q.spent.minutes >= q.plan.minutes ? `the ${q.plan.minutes} minutes for measuring are used up` : null)

function attempt(q, n, at, cwd, c) {
  const h = hypothesis(q, n)
  sealed(q)
  const commit = commitOf(at, cwd)
  const count = q.hypotheses.reduce((s, x) => s + x.tried.length, 0)
  if (count >= q.plan.tries) throw new Error(`${count} versions were measured, as many as were planned. Settle the best one, or close the question`)
  if (over(q)) throw new Error(`${over(q)}. Close the question with what is known`)
  if (git(['merge-base', q.plan.baseline, commit], { cwd, allowFail: true }).trim() !== q.plan.baseline || commit === q.plan.baseline) throw new Error(`the version has to be built on ${q.plan.baseline.slice(0, 8)}, or more than this one change is compared`)
  const files = git(['diff', '--name-only', '--no-renames', '-z', q.plan.baseline, commit], { cwd }).split('\0').filter(Boolean)
  const closed = files.filter((f) => f === q.plan.measure.script || matches(f, c.autonomy.protect))
  if (closed.length) throw new Error(`it changes ${closed.join(', ')}: a candidate leaves its measure and what the owner protected as they are`)
  const r = measure(q, commit, cwd, c)
  const [row, size] = [git(['diff', '--shortstat', q.plan.baseline, commit], { cwd }).trim(), { files: files.slice(0, 12) }]
  // What it printed is not shown: it could tell about the cases held back.
  if (r.error) { h.tried.push({ at: new Date().toISOString(), commit, error: r.status, ...size }); return `explanation ${h.n} at ${commit.slice(0, 8)}: the measure fails on it (${r.status}). Try the version on an example of your own` }
  const seen = versus(q.plan.start, part(q, r.cases, false), { ...q.plan, atLeast: q.plan.measure.atLeast })
  // Only that they exist is said of the cases held back; their result is not kept where somebody could look.
  h.tried.push({ at: new Date().toISOString(), commit, seen, ...size })
  return `explanation ${h.n} at ${commit.slice(0, 8)} (${row}), cases for trying: ${against(seen)}. ${seen.verdict === 'better' ? `Its answer comes from the cases held back, once: node .ai-kit/research.mjs settle ${q.id} ${h.n}` : `${seen.verdict === 'worse' ? 'It does harm' : 'Nothing that can be told from chance'}: refine it, or settle it as it is`}`
}
function settle(q, n, cwd, c) {
  const h = hypothesis(q, n)
  sealed(q)
  if (over(q)) throw new Error(`${over(q)}. Close the question with what is known`)
  const best = h.tried.filter((t) => t.seen).sort((a, b) => b.seen.to - a.seen.to)[0]
  if (!best) throw new Error(`explanation ${h.n} was not measured yet: "try" it first`)
  // Both are measured now: a record that was written earlier is not what a verdict rests on.
  const was = measure(q, q.plan.baseline, cwd, c)
  const r = was.error ? was : measure(q, best.commit, cwd, c)
  if (r.error) throw new Error(`the measure fails${was.error ? ' on the present version' : ''} (${r.status})`)
  if (JSON.stringify(part(q, was.cases, false)) !== JSON.stringify(q.plan.start)) throw new Error('the present version gives other results than when the plan was fixed: the measure or its records were changed. Drop the question')
  // Every look at the same cases makes a lucky hit more likely, so all of them share the chance that is allowed.
  const seen = versus(part(q, was.cases, true), part(q, r.cases, true), { ...q.plan, atLeast: q.plan.measure.atLeast, maxChance: q.plan.maxChance / q.plan.looks })
  h.result = { ...seen, at: new Date().toISOString(), commit: best.commit }
  h.state = seen.verdict === 'better' ? 'supported' : seen.verdict === 'worse' ? 'rejected' : 'no answer'
  const left = q.hypotheses.filter((x) => x.state === 'open')
  return `explanation ${h.n}, plan ${q.plan.seal}: ${h.state.toUpperCase()}. Cases held back: ${against(seen)}, needed at least +${q.plan.measure.atLeast} and chance below ${round(100 * q.plan.maxChance / q.plan.looks)} of 100. On the cases for trying it was ${best.seen.from} -> ${best.seen.to}; you were ${h.sure}% sure.\n${left.length ? `Still open: ${left.map((x) => x.n).join(', ')}` : `All are settled: node .ai-kit/research.mjs close ${q.id} --learned "..." --when "..."`}${h.state === 'supported' ? `\nNothing is in use by this. ${best.commit.slice(0, 8)} goes the usual way, with checks and review.` : ''}`
}
function close(q, o, cwd, c) {
  const left = q.hypotheses.filter((h) => h.state === 'open' && !over(q))
  if (q.state !== 'planned') throw new Error(`${q.id} is ${q.state}. Without a result it is dropped: drop ${q.id} --why "..."`)
  if (left.length) throw new Error(`explanation ${left.map((h) => h.n).join(', ')} has no result yet`)
  if (!text(o.learned) || !text(o.when)) throw new Error('--learned "what holds, under which condition" --when "files or kind:<kind> it is about"')
  const won = q.hypotheses.filter((h) => h.state === 'supported').sort((a, b) => b.result.gain - a.result.gain)
  // A reason in the memory has 300 characters: every explanation keeps its result and gives up words.
  const why = q.hypotheses.map((h) => `${short(h.how, Math.floor(300 / q.hypotheses.length) - 45)}: ${h.state}${h.result ? ` (${h.result.from} -> ${h.result.to}, ${h.result.n} cases)` : ''}`).join('; ')
  // One question on one project: what was seen here. A second source elsewhere is what widens it, not a word.
  const r = put({ lesson: o.learned, when: o.when.split(',').map((w) => w.trim()).filter(Boolean), why: short(why, 300), status: 'observation', source: `question ${q.id}` }, { cwd, c })
  if (r.did === 'refused') throw new Error(r.text)
  Object.assign(q, { state: 'closed', closed: new Date().toISOString(), learned: o.learned, lesson: r.id, ...(won[0] ? { version: won[0].result.commit } : {}) })
  delete q.plan.start
  return `closed ${q.id}. ${r.text}`
}

/* ---------- Where every change came from ---------- */

/** All changes of the way of working that were tried, from the records of both ways of trying. */
export function lineage(cwd = ROOT, c = config()) {
  const into = (commit) => { try { git(['merge-base', '--is-ancestor', commit, c.base], { cwd }); return true } catch { return false } }
  const ours = Object.values(all(cwd)).flatMap((q) => q.hypotheses.filter((h) => h.tried.length).map((h) => {
    const commit = h.result?.commit ?? h.tried.at(-1).commit
    return { at: h.result?.at ?? h.tried.at(-1).at, by: `question ${q.id}`, seal: q.plan.seal, parent: q.plan.baseline.slice(0, 8), version: commit.slice(0, 8), change: h.how, because: q.gap.what, supposed: h.because, result: h.result ? against(h.result) : 'not settled', verdict: h.state, regress: h.result?.lost ? `worse in ${h.result.lost} cases` : 'none seen', cost: `${h.tried.length} version(s); the question took ${q.spent.minutes} min of measuring`, now: h.state === 'supported' ? (into(commit) ? `in ${c.base}` : 'not merged') : 'not taken', back: h.state === 'supported' ? `git revert ${commit.slice(0, 8)}` : '' }
  }))
  const theirs = Object.values(load('evolution', {}, cwd).items ?? {}).filter((x) => x.trials?.length || x.results?.length || x.history?.some((h) => h.to === 'active')).map((x) => {
    const r = x.results?.at(-1)
    return { at: x.history.at(-1).at, by: `candidate ${x.id}`, parent: x.versions.length > 1 ? `version ${x.versions.length - 1}` : 'what was there', version: `version ${x.versions.length}`, change: `${x.kind}: ${x.name}`, because: x.what, supposed: x.versions.at(-1).expects, result: r ? `${r.candidate} of ${r.cases} with it, ${r.baseline} without` : `${x.trials.length} tasks on trial`, verdict: r?.verdict ?? x.state, regress: 'see evolve.mjs backlog', cost: `${x.trials.length} tasks`, now: x.state, back: x.state === 'active' ? `node .ai-kit/evolve.mjs rollback ${x.id} --why "..."` : '' }
  })
  return [...ours, ...theirs].sort((a, b) => (a.at < b.at ? -1 : 1))
}
const lineageText = (l) => l.map((x) => `${x.at.slice(0, 10)}  ${x.by}: ${x.parent} -> ${x.version}  ${x.verdict.toUpperCase()}, ${x.now}${x.seal ? `, plan ${x.seal}` : ''}\n  change: ${short(x.change, 160)}\n  because: ${short(x.because, 160)}\n  result: ${x.result}; ${x.regress}; ${x.cost}${x.back ? `\n  back: ${x.back}` : ''}`).join('\n') || 'No change of the way of working was tried yet.'

/* ---------- The cycle ---------- */

/** The one next step, or why there is none. */
export function nextStep(cwd = ROOT, c = config()) {
  const run = 'node .ai-kit/research.mjs'
  const q = openOnes(cwd).sort((a, b) => (a.state === b.state ? 0 : a.state === 'planned' ? -1 : 1))[0]
  if (q?.state === 'planned') {
    const h = q.hypotheses.find((x) => x.state === 'open')
    if (!h || over(q)) return `${run} close ${q.id} --learned "..." --when "..."${over(q) ? ` (${over(q)})` : ''}`
    return h.tried.some((t) => t.seen) ? `${run} settle ${q.id} ${h.n}, or refine and try it again` : `build explanation ${h.n} (${short(h.how, 90)}) as a commit on ${q.plan.baseline.slice(0, 8)}, then ${run} try ${q.id} ${h.n} --at <commit>`
  }
  if (q) return `${run} plan ${q.id}`
  const g = gaps(cwd, c).filter((x) => !x.aside && !Object.values(all(cwd)).some((y) => y.gap.key === x.key && !OPEN.includes(y.state)))[0]
  return g ? `${run} ask ${g.id}` : null
}
/** inRun: for a run, which may ask and nothing more. */
export function status(cwd = ROOT, c = config(), { inRun = false } = {}) {
  const m = selfModel(cwd, c)
  const list = Object.values(all(cwd))
  const g = gaps(cwd, c)
  const next = nextStep(cwd, c)
  const n = (s) => m.parts.filter((p) => p.standing === s)
  return [
    `Abilities: ${n('shown').length} shown, ${n('weak').length} weak${n('weak').length ? ` (${n('weak').map((p) => p.name).join(', ')})` : ''}, ${n('mixed').length} mixed, ${n('unproven').length} unproven. From ${m.tasks} finished task(s).`,
    g.length ? `Falls short\n${g.slice(0, 6).map((x) => `  ${x.id}  ${x.what}${x.aside ? '  (a measure: for the owner)' : ''}`).join('\n')}` : 'No limitation was seen often enough to count.',
    openOnes(cwd).length ? `Questions, the most promising first\n${openOnes(cwd).map((q) => `  ${q.id}  ${worthOf(q, list)}  ${q.question}${q.hypotheses.map((h) => `\n    ${h.n}. ${h.state}: ${short(h.how, 120)}${h.tried.at(-1)?.seen ? `; for trying ${h.tried.at(-1).seen.from} -> ${h.tried.at(-1).seen.to}` : ''}`).join('')}`).join('\n')}` : '',
    list.some((q) => q.state === 'closed') ? `Answered\n${list.filter((q) => q.state === 'closed').slice(-4).map((q) => `  ${q.id}  ${q.learned}`).join('\n')}` : '',
    inRun && next && !/ ask /.test(next) ? 'The open question waits for the owner: a run measures no versions.' : next ? `Next: ${next}` : g.some((x) => !x.aside) ? 'Next: nothing by itself. What falls short was asked about already: ask it again with an idea that was not tried, or with more cases.' : 'Next: nothing. Without a weakness that was seen there is no reason to change anything; ordinary work shows the next one.',
  ].filter(Boolean).join('\n')
}
/** For the page, which shows what evolve.mjs noticed in a place of its own. */
export const evolutionOf = (cwd = ROOT, c = config()) => {
  const list = Object.values(all(cwd))
  const { parts, tasks, calibration: cal } = selfModel(cwd, c)
  return {
    tasks, calibration: cal, next: nextStep(cwd, c), gaps: gaps(cwd, c).filter((x) => !x.evolve).map(({ id, what, n, aside }) => ({ id, what, n, aside: !!aside })), lineage: lineage(cwd, c).slice(-20).reverse(),
    parts: parts.map(({ id, name, standing, hit, n, what }) => ({ id, name, standing, hit: hit ?? null, n: n ?? null, what: what ?? null })),
    questions: list.map((q) => ({ id: q.id, question: q.question, state: q.state, because: q.gap.what, learned: q.learned ?? null, worth: worthOf(q, list), minutes: Math.ceil(q.spent.minutes), hypotheses: q.hypotheses.map((h) => ({ how: h.how, state: h.state, from: h.result?.from ?? null, to: h.result?.to ?? null, n: h.result?.n ?? null })) })),
  }
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, id, ...rest] = argv
  const o = options(rest)
  // Measuring takes minutes, so the record is not held meanwhile. It is written back only if nobody else changed the question.
  const on = (work) => {
    const q = structuredClone(all(cwd)[id])
    if (!q) throw new Error(`no question ${id ?? ''}`)
    const was = JSON.stringify(q)
    const write = () => change(cwd, (qs) => { if (JSON.stringify(qs[id]) !== was) { if (!qs[id]) throw new Error('this question is gone'); const s = qs[id].spent; const w = JSON.parse(was).spent; qs[id].spent = { minutes: round(s.minutes + q.spent.minutes - w.minutes), runs: s.runs + q.spent.runs - w.runs }; return false } qs[id] = q; return true })
    let said
    try { said = work(q) } catch (error) { if (q.spent.runs !== JSON.parse(was).spent.runs && q.state === 'planned') write(); throw error }
    if (!write()) throw new Error('another session changed this question meanwhile: look again')
    return said
  }
  if (!command) return status(cwd, c)
  if (command === 'self') return id === '--json' ? JSON.stringify(selfModel(cwd, c), null, 1) : selfText(selfModel(cwd, c))
  if (command === 'gaps') return gaps(cwd, c).map((g) => `${g.id}  ${g.what}\n  seen in: ${g.evidence.slice(0, 6).join(', ')}\n  ${g.aside ? 'about a measure, for the owner' : 'asks'}: ${g.question}`).join('\n') || 'No limitation was seen often enough to count.'
  if (command === 'ask') return ask(id, o._.join(' ').trim(), o, cwd, c)
  if (command === 'plan') return on((q) => plan(q, o._[0], cwd, c))
  if (command === 'try') return on((q) => attempt(q, o._[0], o.at, cwd, c))
  if (command === 'settle') return on((q) => settle(q, o._[0], cwd, c))
  if (command === 'close') return on((q) => close(q, o, cwd, c))
  if (command === 'drop') return on((q) => { if (!OPEN.includes(q.state)) throw new Error(`${q.id} is ${q.state}`); if (!text(o.why)) throw new Error('--why: whoever asks this again reads it'); Object.assign(q, { state: 'dropped', closed: new Date().toISOString(), why: short(o.why, 300) }); return `dropped ${q.id}` })
  if (command === 'lineage') return lineageText(lineage(cwd, c))
  if (command === 'trust') return distrust(cwd, c).map((w) => `${w.what}\n  ${w.evidence.join(', ')}\n  for the owner: ${w.ask}`).join('\n') || 'Nothing in the records speaks against the measures. That is no proof that they are good: node .ai-kit/evaluate.mjs probe'
  throw new Error('commands: (none), self, gaps, ask, plan, try, settle, close, drop, lineage, trust')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
