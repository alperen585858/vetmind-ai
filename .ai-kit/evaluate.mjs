#!/usr/bin/env node
// What got better, how that was measured, how far the measurement can be trusted, and what nobody knows.
// A green check says little until it was seen to turn red for wrong code; that is what "probe" and "trust" are for.
//   node .ai-kit/evaluate.mjs                       the present work, dimension by dimension
//   node .ai-kit/evaluate.mjs probe [--check "<command>"] [--files a,b] [--max 12] [--minutes 3]
//        puts small mistakes into the changed lines, in a temporary checkout, and sees which ones the checks miss
//   node .ai-kit/evaluate.mjs criteria [plan.json]  what the acceptance criteria leave open, and which were true before the work
//   node .ai-kit/evaluate.mjs trust <file>          false alarms and misses of a check or a reader, on cases with a known answer
//   node .ai-kit/evaluate.mjs judged <file>         enters what somebody found who did not write it (form: --form)
//   node .ai-kit/evaluate.mjs hold                  measures earlier gains again: are they still there?
//   node .ai-kit/evaluate.mjs trend                 the latest tasks and checks against the ones before
// It informs. What may be merged is decided by verify.mjs, the auditor and the owner.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { REVIEW, judgement, median, weigh } from './compare.mjs'
import { tested } from './evolve.mjs'
import { current, outcome } from './flow.mjs'
import { SOURCE } from './hygiene.mjs'
import { redact } from './integrity.mjs'
import { ROOT, changedFiles, config, git, isGate, isMain, isTest, matches, mergeBase, readState, snapshot } from './lib.mjs'
import { keepState, lastNumber } from './loop.mjs'
import { methodOf } from './discover.mjs'
import { decisionOf, doubts } from './reason.mjs'
import { cli, currentBranch, hollow, load, options, readLog, runCheck, save, shortId, slug } from './state.mjs'
import { changedTestSteps, inCheckout } from './verify.mjs'

const short = (t, n = 160) => { const s = redact(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const percent = (x) => `${Math.round(x * 100)}%`
/** Where the true share lies, 19 times out of 20, after seeing hit of n (Wilson). Small numbers give a wide answer. */
export function between(hit, n) {
  if (!n) return [0, 1]
  const [z, p] = [1.96, hit / n]
  const middle = (p + z * z / (2 * n)) / (1 + z * z / n)
  const wide = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n)
  return [Math.max(0, middle - wide), Math.min(1, middle + wide)]
}

// ---------------------------------------------------------------- deliberate mistakes

/** One line, without what stands in strings and comments: the same length, so that places stay the same. */
export function bare(line, path = '') {
  const hash = /\.(py|rb)$/.test(path)
  let out = ''
  for (let i = 0; i < line.length;) {
    const c = line[i]
    if (!hash && line.startsWith('//', i)) return out + ' '.repeat(line.length - i)
    if (hash && c === '#') return out + ' '.repeat(line.length - i)
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1
      const end = Math.min(line.length, j + 1)
      out += `${c}${' '.repeat(Math.max(0, end - i - 2))}${end - i > 1 ? c : ''}`
      i = end
    } else { out += c; i++ }
  }
  return out
}
const SWAPS = [
  [/===/g, '!=='], [/!==/g, '==='], [/(?<![=!<>])==(?!=)/g, '!='], [/!=(?!=)/g, '=='],
  [/<=/g, '<'], [/(?<![=>])>=/g, '>'], [/(?<= )<(?= )/g, '<='], [/(?<= )>(?= )/g, '>='],
  [/&&/g, '||'], [/\|\|/g, '&&'], [/(?<= )and(?= )/g, 'or', /\.py$/], [/(?<= )or(?= )/g, 'and', /\.py$/],
  [/\btrue\b/g, 'false'], [/\bfalse\b/g, 'true'], [/\bTrue\b/g, 'False', /\.py$/], [/\bFalse\b/g, 'True', /\.py$/],
  [/(?<=[\w)\]] )\+(?= [\w(])/g, '-'], [/(?<=[\w)\]] )-(?= [\w(])/g, '+'], [/(?<=[\w)\]] )\*(?= [\w(])/g, '/'], [/(?<=[\w)\]] )\/(?= [\w(])/g, '*'],
  [/\bMath\.max\b/g, 'Math.min'], [/\bMath\.min\b/g, 'Math.max'], [/(?<=[(\s])!(?=[\w(])/g, ''],
  [/(?<![\w.'"#-])\d+(?![\w.'"%])/g, (n) => String(Number(n) + 1)],
]
/** Every single small mistake one line can hold: {path, line, at, was, now, text}. */
export function mistakes(path, lines, texts) {
  const out = []
  for (const n of lines) {
    const line = texts[n - 1] ?? ''
    const code = bare(line, path)
    if (/^\s*(import|from|export \*|package|use|#include|\*|\/\*|@)/.test(code)) continue
    for (const [re, to, only] of SWAPS) {
      if (only && !only.test(path)) continue
      for (const m of code.matchAll(re)) {
        const now = typeof to === 'function' ? to(m[0]) : to
        out.push({ path, line: n, at: m.index, was: m[0], now, text: line.slice(0, m.index) + now + line.slice(m.index + m[0].length) })
      }
    }
  }
  return out
}
/** Spread over lines and places before a second mistake on one line; the same choice every time. */
export function choose(list, max) {
  const seen = {}
  return list.map((m) => ({ m, turn: (seen[`${m.path}:${m.line}`] = (seen[`${m.path}:${m.line}`] ?? 0) + 1), order: shortId(`${m.path}:${m.line}:${m.at}${m.now}`) }))
    .sort((a, b) => a.turn - b.turn || (a.order < b.order ? -1 : 1)).slice(0, max).map(({ m }) => m).sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1))
}
/** Lines that this branch added or changed, per file. */
function addedLines(from, to, cwd) {
  const out = {}
  let path = null
  for (const l of git(['diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', from, to], { cwd }).split('\n')) {
    if (l.startsWith('+++ ')) path = l.startsWith('+++ b/') ? l.slice(6).replace(/\t$/, '') : null
    const at = /^@@ [^+]*\+(\d+)(?:,(\d+))? @@/.exec(l)
    if (at && path) (out[path] ??= []).push(...Array.from({ length: Number(at[2] ?? 1) }, (_, i) => Number(at[1]) + i))
  }
  return out
}
/** The checks that should notice: the ones named, else the tests of this change, else the configured ones for these files. */
function guards(o, files, c) {
  if (o.check.length) return o.check.map((run) => ({ name: run, run, given: true }))
  const own = changedTestSteps(files, c)
  if (own.length) return own
  return c.checks.filter((s) => files.some((f) => matches(f.path, s.when ?? ['**'])))
}
export function probe(o, cwd = ROOT, c = config()) {
  const max = Number(o.max ?? c.evaluation.maxMistakes)
  const minutes = Number(o.minutes ?? c.evaluation.maxMinutes)
  if (!(max >= 1 && max <= 60) || !(minutes > 0 && minutes <= 60)) throw new Error('--max is 1 to 60, --minutes up to 60')
  const files = changedFiles({ cwd, base: c.base })
  const steps = guards(o, files, c)
  if (!steps.length) throw new Error('no check covers this change, so there is nothing to test: name one with --check, or add it in .ai-kit/config.json')
  const ref = `refs/ai-kit/probe/${process.pid}`
  const now = keepState(ref, cwd)
  const until = Date.now() + minutes * 60_000
  try {
    const wanted = (o.files ?? '').split(',').map((f) => f.trim()).filter(Boolean)
    const lines = wanted.length ? Object.fromEntries(wanted.map((f) => { if (!existsSync(join(cwd, f))) throw new Error(`${f} does not exist`); return [f, readFileSync(join(cwd, f), 'utf8').split('\n').map((_, i) => i + 1)] })) : addedLines(mergeBase(c.base, 'HEAD', cwd), now, cwd)
    const all = Object.entries(lines).filter(([p]) => SOURCE.test(p) && !isTest(p, c) && !isGate(p, c)).flatMap(([p, l]) => mistakes(p, l, git(['show', `${now}:${p}`], { cwd }).split('\n')))
    if (!all.length) return { tried: 0, caught: 0, missed: [], why: 'no changed line of product code in which a small mistake could be made' }
    return inCheckout(now, (dir) => {
      const run = (seconds) => {
        for (const s of steps) {
          const r = runCheck(s.run, { cwd: join(dir, s.cwd ?? ''), minutes: seconds / 60, alone: true })
          if (r.refused) throw new Error(`${s.run}: ${r.output}`)
          if (!r.ok) return { ok: false, output: r.output }
        }
        return { ok: true }
      }
      const started = Date.now()
      const first = run(minutes * 60)
      const took = (Date.now() - started) / 1000
      // Without this, a check that is red anyway would look like one that catches everything.
      if (!first.ok) return { tried: 0, caught: 0, missed: [], unusable: `the checks fail without any mistake: ${short(first.output.trim().split('\n').slice(-3).join(' '), 200)}` }
      const missed = []
      let caught = 0
      let tried = 0
      const picked = choose(all, max)
      for (const m of picked) {
        if (Date.now() + took * 1000 > until && tried) break
        const file = join(dir, m.path)
        const was = readFileSync(file, 'utf8')
        const texts = was.split('\n')
        texts[m.line - 1] = m.text
        writeFileSync(file, texts.join('\n'))
        try { if (run(Math.max(10, took * 5)).ok) missed.push({ at: `${m.path}:${m.line}`, was: short(m.was, 20), now: m.now, code: short(texts[m.line - 1], 120) }); else caught++ } finally { writeFileSync(file, was) }
        tried++
      }
      // Once more at the end: a check that is red now depends on something besides the code.
      const last = run(Math.max(10, took * 5))
      return { tried, caught, missed, possible: all.length, seconds: Math.round((Date.now() - started) / 100) / 10, by: steps.map((s) => s.name), ...(last.ok ? {} : { unusable: 'the same checks passed at the beginning and fail at the end, without a mistake: they depend on more than the code' }) }
    }, { cwd, c })
  } finally { git(['update-ref', '-d', ref], { cwd, allowFail: true }) }
}
export function probeText(p) {
  if (p.unusable) return `NOTHING LEARNED: ${p.unusable}`
  if (!p.tried) return p.why
  const [low, high] = between(p.caught, p.tried)
  return [`${p.caught} of ${p.tried} deliberate mistakes were noticed by ${p.by.join(', ')} (${p.possible} were possible, ${p.seconds}s). With so many tries the true share lies between ${percent(low)} and ${percent(high)}.`,
    ...p.missed.map((m) => `NOT NOTICED  ${m.at}: "${m.was}" became "${m.now || 'nothing'}": ${m.code}`),
    p.missed.length ? 'Each of these is a wrong program that the checks accept. Add the case that tells them apart, or say why it makes no difference; some do not.' : ''].filter(Boolean).join('\n')
}

// ---------------------------------------------------------------- acceptance criteria

const ASKED = {
  bug: [['a case that fails without the repair', /\b(fail|before|without|regress|reproduc|repeat)/i]],
  measure: [['a number, measured before and after', /\d|\b(measure|faster|smaller|less|fewer)/i]],
  show: [['what somebody sees who uses it, looked at in the running product', /\b(see|look|screen|show|visible|keyboard|contrast|reader|click|open)/i, true]],
  add: [['what happens with empty, wrong or missing input', /\b(empty|wrong|invalid|missing|error|fail|refus|reject|without|no )/i]],
  keep: [['that behaviour stayed the same', /\b(same|unchanged|untouched|existing|still)/i]],
}
/** What a list of criteria leaves open for this kind of work. @returns {string[]} */
export function openIn(criteria, kind = null) {
  const out = criteria.flatMap((k) => { const why = k.check && hollow(k.check); return why ? [`"${short(k.text, 80)}" proves nothing: ${why} (${short(k.check, 60)})`] : [] })
  const checks = criteria.map((k) => k.check).filter(Boolean)
  if (checks.length > 1 && new Set(checks).size === 1) out.push('all criteria run the same command, so it cannot say which one is met')
  if (criteria.length && !checks.length) out.push('no criterion has a command; all of them rest on somebody\'s word')
  const said = criteria.map((k) => `${k.text} ${k.manual ?? ''}`).join('\n')
  for (const [what, re, look] of ASKED[methodOf(kind)] ?? []) if (!re.test(said) && !(look && criteria.some((k) => k.manual))) out.push(`nothing asks for ${what}`)
  return out
}
/** Which criteria passed already before the work: those say nothing about it. */
function trueBefore(criteria, from, cwd, c) {
  const own = criteria.filter((k) => k.check && !hollow(k.check))
  return own.length ? inCheckout(from, (dir) => own.filter((k) => runCheck(k.check, { cwd: dir, minutes: 3 }).ok), { cwd, c }) : []
}

// ---------------------------------------------------------------- who checks the checker

/** rows: {truth: good|bad, said: good|bad}. A false alarm is a good one called bad, a miss a bad one called good. */
export function confusion(rows) {
  const of = (truth) => rows.filter((r) => r.truth === truth)
  const wrong = (truth) => of(truth).filter((r) => r.said !== truth)
  const [alarms, misses] = [wrong('good'), wrong('bad')]
  const upTo = (k, n) => between(k, n)[1]
  return { good: of('good').length, bad: of('bad').length, alarms: alarms.map((r) => r.name), misses: misses.map((r) => r.name), alarmsUpTo: upTo(alarms.length, of('good').length), missesUpTo: upTo(misses.length, of('bad').length) }
}
const TRUST = `{"check": "command, run in each folder", "repeat": 3, "good": ["folder with a right result"], "bad": ["folder with a wrong one, made on purpose"]}
or, for a reader: {"reader": "who", "rows": [{"name": "case a", "truth": "good | bad", "said": "good | bad"}]}`
export function trust(d, cwd = ROOT) {
  let rows
  const unstable = []
  if (Array.isArray(d.rows)) {
    if (!d.reader || d.rows.some((r) => !['good', 'bad'].includes(r.truth) || !['good', 'bad'].includes(r.said))) throw new Error(TRUST)
    rows = d.rows.map((r, i) => ({ name: String(r.name ?? i + 1), truth: r.truth, said: r.said }))
  } else {
    if (!d.check || !d.good?.length || !d.bad?.length) throw new Error(`a check is only known when it saw both, right and wrong:\n${TRUST}`)
    const repeat = d.repeat ?? 2
    if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 10)) throw new Error('"repeat" is 1 to 10')
    rows = [...d.good.map((dir) => [dir, 'good']), ...d.bad.map((dir) => [dir, 'bad'])].map(([dir, truth]) => {
      const at = resolve(cwd, dir)
      if (!existsSync(at) || !statSync(at).isDirectory()) throw new Error(`${dir} is no folder`)
      const said = Array.from({ length: repeat }, () => { const r = runCheck(d.check, { cwd: at, minutes: 3 }); if (r.refused) throw new Error(r.output); return r.ok })
      if (new Set(said).size > 1) unstable.push(dir)
      // Passing once is enough to let a wrong result through, failing once enough to stop a right one.
      return { name: dir, truth, said: truth === 'bad' ? (said.some(Boolean) ? 'good' : 'bad') : said.every(Boolean) ? 'good' : 'bad' }
    })
  }
  const r = { ...confusion(rows), unstable }
  r.word = unstable.length ? 'UNSTABLE' : r.misses.length ? 'MISSES WHAT IS WRONG' : r.alarms.length ? 'RAISES FALSE ALARMS' : 'held up on these cases'
  return { ...r, what: short(d.check ?? d.reader, 100) }
}
const trustText = (r) => [`${r.word}: ${r.what}`,
  `missed ${r.misses.length} of ${r.bad} wrong ones${r.misses.length ? ` (${r.misses.join(', ')})` : ''}; up to ${percent(r.missesUpTo)} would fit these numbers`,
  `false alarm for ${r.alarms.length} of ${r.good} right ones${r.alarms.length ? ` (${r.alarms.join(', ')})` : ''}; up to ${percent(r.alarmsUpTo)} would fit`,
  r.unstable.length ? `different answers for the same content: ${r.unstable.join(', ')}` : ''].filter(Boolean).join('\n')

// ---------------------------------------------------------------- over time

/** Gains of earlier loops, measured once more with the command they were measured with. */
export function hold(cwd = ROOT) {
  const last = new Map()
  for (const l of readLog('loops', cwd)) if (l.score && l.helped && Number.isFinite(l.to)) last.set(l.score, l)
  return [...last.values()].slice(-10).map((l) => {
    const seen = Array.from({ length: Math.max(1, Math.min(l.repeat ?? 1, 5)) }, () => { const r = runCheck(l.score, { cwd }); return r.ok ? lastNumber(r.output) : null })
    if (seen.includes(null)) return { goal: l.goal, was: l.to, now: null, word: 'cannot be measured any more' }
    const now = median(seen)
    const lost = l.better === 'lower' ? now - l.to : l.to - now
    const won = Math.abs(l.from - l.to)
    const allowed = Math.max(l.margin ?? 0, won * 0.1)
    return { goal: l.goal, from: l.from, was: l.to, now, word: lost <= allowed ? 'still there' : lost >= won ? 'GONE' : 'PARTLY GONE' }
  })
}
/** The last n finished tasks against the n before. Tasks differ, so this is a sign to look, not a verdict. */
export function trend(attempts, runs, c = config()) {
  const done = [...new Map(attempts.map((a) => [a.id, a])).values()].filter((a) => ['done', 'blocked'].includes(a.state))
  const n = Math.min(20, Math.floor(done.length / 2))
  const e = c.experiments
  const [now, before] = [done.slice(-n), done.slice(-2 * n, -n)]
  const tasks = n < e.minPairs ? null : weigh(now.map(tested), before.map(tested), { priorities: e.priorities, maxChance: e.maxChance, minPairs: e.minPairs })
  const times = {}
  for (const r of runs) for (const s of r.steps ?? []) if (s.ok && s.reused === undefined) (times[s.name.replace(/ \(\d+\)$/, '')] ??= []).push(s.seconds)
  const slower = Object.entries(times).flatMap(([name, t]) => { const k = Math.min(10, Math.floor(t.length / 2)); if (k < 5) return []; const [a, b] = [median(t.slice(-k)), median(t.slice(-2 * k, -k))]; return a > b * 1.25 && a - b > 1 ? [{ name, before: b, now: a }] : [] })
  return { n, finished: done.length, tasks, slower }
}
function trendText(t, c) {
  return [
    t.tasks ? `last ${t.n} finished tasks against the ${t.n} before: ${t.tasks.verdict.toUpperCase()}. ${t.tasks.why}\n${t.tasks.metrics.filter((m) => m.with !== m.without).map((m) => `  ${m.name}: ${m.without} -> ${m.with}, ${m.word}`).join('\n')}` : `${t.finished} finished tasks are recorded; ${2 * c.experiments.minPairs} are needed to compare`,
    ...t.slower.map((s) => `SLOWER  check "${s.name}": ${s.before}s -> ${s.now}s`),
    'The tasks were not the same, so a difference says where to look, not what caused it. For a cause: experiment.mjs.',
  ].filter(Boolean).join('\n')
}

// ---------------------------------------------------------------- the present work

const evidenceName = (cwd) => `evidence/${slug(currentBranch(cwd))}`
/** Evidence counts for exactly the content it was found on. */
const contentOf = (cwd) => snapshot({ cwd }).id ?? 'none'
export const evidence = (cwd = ROOT) => { const e = load(evidenceName(cwd), {}, cwd); const id = contentOf(cwd); return Object.fromEntries(Object.entries(e).filter(([, v]) => v.id === id)) }
export const keepEvidence = (name, value, cwd = ROOT) => save(evidenceName(cwd), { ...load(evidenceName(cwd), {}, cwd), [name]: { id: contentOf(cwd), at: new Date().toISOString(), ...value } }, cwd)

/**
 * Every dimension with what is known and from where. "measured" by a command, "judged" by somebody who did not
 * write it, or unknown. Nothing is added up: a sum would hide what is missing.
 */
export function assessment(cwd = ROOT, c = config()) {
  const w = current(cwd)
  const e = evidence(cwd)
  const { id } = snapshot({ cwd })
  const receipt = id && readState(`verify-${id}`)
  const came = w ? outcome(w, cwd) : {}
  const p = e.probe
  const j = e.judged
  const plan = load(`plans/${slug(currentBranch(cwd))}`, null, cwd)
  const criteria = w?.criteria?.length ? w.criteria : plan?.criteria ?? []
  const serious = j?.findings.filter((f) => f.serious) ?? []
  const rows = []
  const add = (name, state, says, trust) => rows.push({ name, state, says, ...(trust ? { trust } : {}) })
  const proof = receipt?.regressionProof?.result
  if (receipt) add('correct', 'measured', `checks on this content: ${receipt.result}${proof === 'proved' ? '; the changed tests fail on the old code' : proof === 'not proved' ? '; THE CHANGED TESTS ALSO PASS ON THE OLD CODE' : ''}`,
    p && !p.unusable && p.tried ? `they noticed ${p.caught} of ${p.tried} deliberate mistakes` : p?.unusable ? `not usable: ${p.unusable}` : 'nobody knows whether they would notice a mistake: evaluate.mjs probe')
  else add('correct', 'unknown', id ? 'nothing was checked on this content: verify.mjs' : 'no code changed')
  if (j) add('code quality', 'judged', `${j.by}: ${serious.length} serious and ${j.findings.length - serious.length} other finding(s)${serious.length ? `, first: ${serious[0].at}: ${serious[0].what}` : ''}`, 'one reader')
  else add('code quality', 'unknown', 'nobody read it who did not write it')
  add('use for people', j?.ratings.value ? 'judged' : 'unknown', j?.ratings.value ? `${j.ratings.value} of 5 in the eyes of ${j.by}` : 'only people who use it can say', j?.ratings.value ? 'an opinion; use shows it, not a reader' : undefined)
  if (w && ['show'].includes(methodOf(w.kind)) || e.seen) add('user experience', e.seen ? 'judged' : 'unknown', e.seen ? e.seen.says : 'nobody looked at the running interface', e.seen?.trust)
  add('upkeep', j?.ratings.upkeep ? 'judged' : 'unknown', j?.ratings.upkeep ? `${j.ratings.upkeep} of 5 in the eyes of ${j.by}` : 'not judged')
  add('speed and cost', came.measured?.from != null ? 'measured' : 'unknown', came.measured?.from != null ? `${came.measured.goal}: ${came.measured.from} -> ${came.measured.to ?? '-'}${came.measured.gain ? '' : ', NO GAIN'}` : 'not measured; needed only if it matters here')
  const flaky = readLog('runs', cwd).filter((r) => r.id === id && id)
  const contradicted = flaky.some((r) => r.failed) && flaky.some((r) => !r.failed && !r.quick)
  add('reliability', contradicted ? 'measured' : 'unknown', contradicted ? 'the same content failed once and passed once' : 'the checks say nothing about load, time or failing neighbours')
  const open = [...openIn(criteria, w?.kind), ...(e.before?.already ?? []).map((t) => `"${t}" was true before the work, so it proves nothing about it`), ...(w ? doubts(decisionOf(w.id, cwd)).map((a) => `assumed, not proved: ${a.text}`) : [])]
  return { version: 1, work: w?.title ?? null, content: id, dimensions: rows, criteria: criteria.length, open }
}
export function assessmentText(a) {
  return [a.work ? `Work: ${a.work}` : 'No work was begun with flow.mjs; this looks at the branch alone.',
    ...a.dimensions.map((d) => `${d.state === 'unknown' ? '?' : d.state === 'judged' ? '~' : '='} ${d.name}: ${d.says}${d.trust ? ` (${d.trust})` : ''}`),
    a.open.length ? `Open:\n${a.open.map((x) => `- ${x}`).join('\n')}` : '', '= measured, ~ judged by somebody, ? not known. Report the last ones too.'].filter(Boolean).join('\n')
}
/** For the record of a finished task: numbers, not sentences. */
export function kept(cwd = ROOT) {
  const { probe: p, judged: j } = evidence(cwd)
  return { ...(p?.tried ? { probe: { tried: p.tried, caught: p.caught } } : {}), ...(j ? { judged: { quality: j.quality, ...j.ratings } } : {}) }
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest, { many: ['check'], flags: ['json', 'form'] })
  const json = () => { if (!o._[0]) throw new Error(`${command} needs a file`); return JSON.parse(readFileSync(resolve(cwd, o._[0]), 'utf8')) }
  if (!command || command === '--json') { const a = assessment(cwd, c); return command ? JSON.stringify(a, null, 1) : assessmentText(a) }
  if (command === 'probe') { const before = contentOf(cwd); const p = probe(o, cwd, c); if (contentOf(cwd) !== before) return { text: `${probeText(p)}\nThe code changed meanwhile, so this is not kept: it belongs to the content before.`, code: 1 }; keepEvidence('probe', p, cwd); return { text: probeText(p), code: p.unusable || p.missed.length ? 1 : 0 } }
  if (command === 'criteria') {
    const w = current(cwd)
    const plan = o._[0] ? json() : load(`plans/${slug(currentBranch(cwd))}`, null, cwd)
    const list = (o._[0] ? null : w?.criteria) ?? plan?.criteria ?? []
    if (!list.length) return { text: 'there are no criteria. How will somebody see that it is right?', code: 1 }
    const already = trueBefore(list, w?.from ?? mergeBase(c.base, 'HEAD', cwd), cwd, c).map((k) => short(k.text, 80))
    if (!o._[0]) keepEvidence('before', { already }, cwd)
    const all = [...openIn(list, w?.kind), ...already.map((t) => `"${t}" was true before the work, so it proves nothing about it`)]
    return all.length ? { text: all.map((x) => `- ${x}`).join('\n'), code: 1 } : `${list.length} criteria: each can fail, and failed before the work. Whether they are the right ones is for the owner to say.`
  }
  if (command === 'trust') { const r = trust(json(), cwd); return { text: o.json ? JSON.stringify(r, null, 1) : trustText(r), code: r.word.startsWith('held') ? 0 : 1 } }
  if (command === 'judged') { if (o.form) return REVIEW; const d = judgement(json()); keepEvidence('judged', d, cwd); return `kept for this content: ${d.findings.length} finding(s) by ${d.by}` }
  if (command === 'hold') { const all = hold(cwd); return all.length ? { text: all.map((h) => `${h.word}: ${h.goal}, ${h.from ?? '?'} -> ${h.was} then, ${h.now ?? '-'} now`).join('\n'), code: all.some((h) => /GONE/.test(h.word)) ? 1 : 0 } : 'no gain was measured by a loop yet' }
  if (command === 'trend') return trendText(trend(readLog('attempts', cwd), readLog('runs', cwd), c), c)
  throw new Error('commands: (none), probe, criteria, trust, judged, hold, trend')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
