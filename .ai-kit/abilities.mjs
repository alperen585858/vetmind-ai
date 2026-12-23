// What this way of working can do: the list of its abilities, what each has shown in the records, how work went by
// kind, and how estimates compare with what came. Made anew each time it is asked for, so it is never older than the
// records. Read by flow.mjs, research.mjs and the page. It writes nothing.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { backlog } from './backlog.mjs'
import { median } from './compare.mjs'
import { between } from './evaluate.mjs'
import { methods } from './experiment.mjs'
import { endedOf } from './improve.mjs'
import { ROOT, config } from './lib.mjs'
import { present } from './kit.mjs'
import { lessons } from './memory.mjs'
import { alike } from './reason.mjs'
import { load, readLog } from './state.mjs'

const short = (t, n = 160) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s }
const mean = (l) => l.reduce((n, x) => n + x, 0) / Math.max(1, l.length)
const round = (x) => Math.round(x * 1000) / 1000
const percent = (x) => `${Math.round(100 * x)}%`
const first = (a) => a.state === 'done' && a.tries?.length === 1
export const lastOf = (attempts) => [...new Map(attempts.map((a) => [a.id, a])).values()]
const parse = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }

/* ---------- The list ---------- */

/** [id, name, phase, purpose, commands, component, script or skill that has to be there, needs, records that show use, what is not proven]. */
const PARTS = [
  ['gates', 'Checks and gates', '1', 'Decides whether a change is verified, by its risk, and refuses weakened tests, secrets and merges without checks.', ['node .ai-kit/verify.mjs', 'node .ai-kit/integrity.mjs'], 'guard', 'verify.mjs', [], (r) => r.log('runs'), 'Windows'],
  ['review', 'Independent review', '1', 'A second reader judges changes of higher risk before a merge.', ['/finish-batch'], 'auditor', 'verify.mjs', ['gates'], (r) => r.log('audits'), 'how many faults it finds that tests miss'],
  ['memory', 'Engineering memory', '4', 'Keeps lessons and your preferences, hands the fitting ones to a task and drops what does not help.', ['node .ai-kit/memory.mjs list', '/remember'], null, 'memory.mjs', [], (r) => r.lessons, 'whether lessons lower the number of failed attempts'],
  ['discovery', 'Opportunity discovery', '3', 'Finds what is worth building, simplifying or removing, with evidence, and never suggests the same twice.', ['/improve-codebase', 'node .ai-kit/discover.mjs'], 'intelligence', 'discover.mjs', ['memory'], (r) => r.ideas, 'whether users notice what it proposes'],
  ['reasoning', 'Depth of thinking', '5', 'Chooses how much thought a task deserves and keeps the decision with its assumptions.', ['/weigh-options', '/hard-question'], 'intelligence', 'reason.mjs', ['memory'], (r) => r.log('reasoned'), 'whether fewer first attempts fail'],
  ['flow', 'One way for every task', '6', 'Takes everyday work from its beginning to a checked end and records how it went.', ['node .ai-kit/flow.mjs'], 'intelligence', 'flow.mjs', ['gates', 'reasoning'], (r) => r.attempts.filter((a) => a.by === 'session'), 'time saved in a real product'],
  ['agents', 'Agents that share work', '7', 'Decides whether helpers pay off, gives each its own checkout and joins only what was checked.', ['node .ai-kit/team.mjs', '/parallel-work'], 'intelligence', 'team.mjs', ['flow'], (r) => r.log('pieces'), 'time saved: one comparison so far, without a clear answer'],
  ['experiments', 'Controlled experiments', '8', 'Compares two ways of working on the same tasks, with a measure that is fixed beforehand.', ['node .ai-kit/experiment.mjs form'], 'intelligence', 'experiment.mjs', [], (r) => r.log('experiments'), 'small numbers rarely settle anything'],
  ['evaluation', 'Evidence for quality', '9', 'Says what got better and how reliable that is; plants mistakes to see whether tests notice.', ['node .ai-kit/evaluate.mjs', 'node .ai-kit/evaluate.mjs probe'], null, 'evaluate.mjs', ['gates'], (r) => r.attempts.filter((a) => a.probe), 'whether better numbers mean fewer faults later'],
  ['interface', 'Looking at the page', '10', 'Measures and photographs a running page before and after a change, and has it judged blind.', ['/design-interface', 'node .ai-kit/interface.mjs'], 'intelligence', 'interface.mjs', [], (r) => Object.values(r.load('views')?.latest ?? {}), 'taste; people with a screen reader'],
  ['context', 'What to read first', '11', 'Gives a task a short reading list and keeps answers as long as their lines stay the same.', ['node .ai-kit/context.mjs'], null, 'context.mjs', [], (r) => r.attempts.filter((a) => a.reading), 'whether a session reads less'],
  ['efficiency', 'Where the time goes', '12', 'Adds up time and reading from checks, tasks and sessions, and reuses checks on identical content.', ['node .ai-kit/efficiency.mjs'], null, 'efficiency.mjs', ['gates'], (r) => r.log('runs').filter((x) => x.steps?.some((s) => s.reused !== undefined)), 'time saved in a real product'],
  ['objectives', 'Goals over weeks', '13', 'Follows one objective through milestones, with a budget and conditions to stop.', ['/plan-work', 'node .ai-kit/roadmap.mjs'], 'intelligence', 'roadmap.mjs', ['flow'], (r) => [...r.log('objectives'), ...(r.load('roadmap') ? [{}] : [])], 'one objective over real weeks'],
  ['exchange', 'Lessons for other projects', '14', 'Lets marked lessons leave or come in, without names, after your yes.', ['node .ai-kit/exchange.mjs offer'], null, 'exchange.mjs', ['memory'], (r) => [r.load('exchange')].filter(Boolean), 'a lesson that helped elsewhere', (c) => (c.exchange.out || c.exchange.in ? null : 'exchange.in and exchange.out are off')],
  ['evolution', 'Better ways of working', '15', 'Turns what comes back in separate tasks into a better skill or wording, on trial before it stays.', ['/evolve-skills', 'node .ai-kit/evolve.mjs backlog'], 'intelligence', 'evolve.mjs', ['memory', 'experiments'], (r) => Object.values(r.load('evolution')?.items ?? {}), 'one change that stayed and helped'],
  ['selfcheck', 'The kit about itself', '16', 'Finds what is broken in this installation and how to repair it.', ['node .ai-kit/kit.mjs', 'node .ai-kit/kit.mjs advise'], null, 'kit.mjs', [], () => null, 'the first hour of somebody new'],
  ['engine', 'Recursive self-improvement', '17', 'Finds its own weaknesses after every task, tries what you allowed on every other task, and takes back what does harm.', ['node .ai-kit/evolve.mjs engine'], 'intelligence', 'improve.mjs', ['evolution'], (r) => Object.values(r.load('evolution')?.items ?? {}).filter((x) => ['tune setting', 'drop lesson'].includes(x.kind)), 'that improving itself pays off', (c) => (Object.keys(c.evolution.allow).length ? null : 'evolution.allow is empty: it finds and proposes, and tries nothing by itself')],
  ['autopilot', 'Sessions of some hours', '18', 'Works from one sentence and a duration: chooses, builds, checks, keeps or takes back, and reports.', ['/improve Improve this project for 3 hours', 'node .ai-kit/autopilot.mjs status'], 'intelligence', 'autopilot.mjs', ['discovery', 'flow', 'gates'], (r) => r.log('autopilot'), 'a night in a real product', (c) => (c.autonomy.mode === 'discovery' ? 'autonomy.mode is discovery: it looks and writes tasks, and builds nothing' : null)],
  ['judgement', 'Judging ideas', '19', 'Makes an idea beat doing nothing, writes the task text and asks afterwards whether it was worth it.', ['node .ai-kit/discover.mjs look', 'node .ai-kit/evolve.mjs ways'], 'intelligence', 'judgement.mjs', ['discovery'], (r) => r.attempts.filter((a) => a.idea), 'whether better ideas come out'],
  ['research', 'Learning about itself', '26', 'Shows what each ability has proved, asks what causes a weakness, and compares explanations on cases that were held back.', ['node .ai-kit/research.mjs', 'node .ai-kit/research.mjs self'], 'intelligence', 'research.mjs', ['evolution', 'evaluation'], (r) => Object.values(r.load('evolution')?.research ?? {}), 'whether what it finds makes later work better'],
  ['debt', 'Prompt debt', '25', 'Finds what you have to say again and again, why, and whether it gets less after a wish was kept.', ['node .ai-kit/debt.mjs'], null, 'debt.mjs', ['memory'], (r) => Object.values(r.load('prompting')?.units ?? {}), 'that repetitions get fewer; sentences in quite other words', (c) => (c.prompting.read ? null : 'prompting.read is off')],
  ['dashboard', 'This page', '20', 'Shows all of it for the project you are in, on this computer only.', ['/dashboard', 'node .ai-kit/dashboard.mjs open'], 'dashboard', 'dashboard.mjs', [], () => null, 'other browsers than Chrome'],
]
/** What a number here shows about the effect, and only that. */
const EFFECT = {
  experiments: (r) => { const all = r.log('experiments'); return all.length ? `${all.filter((e) => e.verdict === 'improved').length} of ${all.length} found something better` : null },
  evolution: (r) => { const all = Object.values(r.load('evolution')?.items ?? {}); const n = all.filter((x) => x.state === 'active').length; return n ? `${n} change(s) in use` : null },
  autopilot: (r) => { const all = r.log('autopilot'); const n = all.reduce((s, x) => s + (x.done ?? 0), 0); return all.length ? `${n} task(s) kept in ${all.length} session(s)` : null },
  flow: (r) => { const all = r.attempts.filter((a) => a.by === 'session'); return all.length ? `${all.filter((a) => a.state === 'done').length} of ${all.length} tasks finished` : null },
  agents: (r) => { const all = r.log('pieces'); return all.length ? `${all.filter((p) => p.result === 'accepted').length} of ${all.length} pieces accepted` : null },
  review: (r) => { const all = r.log('audits'); return all.length ? `${all.filter((a) => a.verdict === 'REJECT').length} of ${all.length} reviews refused something` : null },
  judgement: (r) => { const all = r.attempts.filter((a) => a.large && a.state === 'done'); return all.length ? `worth seen in ${all.filter((a) => a.useful?.seen).length} of ${all.length} larger tasks` : null },
}
export function capabilities(cwd = ROOT, c = config()) {
  const cache = {}
  const manifest = parse(join(cwd, '.ai-kit/manifest.json'))
  const r = { log: (n) => cache[n] ??= readLog(n, cwd), load: (n) => load(n, null, cwd), attempts: lastOf(readLog('attempts', cwd)), lessons: lessons(cwd, c), ideas: Object.values(backlog(cwd).ideas) }
  const young = ['intelligence', 'trial', 'dashboard']
  return { components: manifest?.components ?? [], list: PARTS.map(([id, name, phase, purpose, commands, component, what, needs, records, open, off]) => {
    const there = present([, , , what], cwd) && (!component || !manifest || manifest.components.includes(component))
    const why = there ? off?.(c) ?? null : component ? `the component "${component}" is not installed` : 'its script is missing'
    const used = there ? records(r) : []
    const times = used === null ? null : used.length
    const last = used?.map((x) => x.at ?? x.added ?? null).filter(Boolean).sort().at(-1) ?? null
    return {
      id, name, phase, purpose, commands, component, needs, uncertain: open, off: why, experimental: young.includes(component) || !component && Number(phase) >= 9,
      state: !there ? 'not installed' : why ? 'limited' : times ? 'in use' : 'ready', used: times, last, effect: there ? EFFECT[id]?.(r) ?? null : null,
    }
  }) }
}

/* ---------- What was foretold, and what came ---------- */

/** Fewer say nothing about how somebody estimates. */
export const FEW = 5
/**
 * Estimates made before the work against its outcome. "sure" is how sure somebody said they were that the first
 * approach works: a feeling in per cent and no probability, which is why it is held against what happened.
 */
export function calibration(attempts) {
  const all = endedOf(attempts)
  const said = all.filter((a) => a.sure > 0)
  const groups = [[0, 60], [60, 80], [80, 101]].flatMap(([from, to]) => {
    const l = said.filter((a) => a.sure >= from && a.sure < to)
    if (!l.length) return []
    const hit = l.filter(first).length
    const [low, high] = between(hit, l.length)
    const told = mean(l.map((a) => a.sure)) / 100
    return [{ from, to, told: round(told), hit, n: l.length, range: [round(low), round(high)], word: l.length < FEW ? 'too few' : told > high ? 'too sure' : told < low ? 'not sure enough' : 'fits' }]
  })
  const timed = all.filter((a) => a.state === 'done' && a.expected && a.minutes >= 1)
  const ratio = timed.length ? round(median(timed.map((a) => a.minutes / a.expected))) : null
  const foreseen = all.filter((a) => a.fears && a.tries?.some((t) => t.failed))
  return {
    sure: groups, said: said.length,
    time: { n: timed.length, ratio, word: timed.length < FEW ? 'too few' : ratio > 1.5 ? 'takes longer' : ratio < 0.67 ? 'takes less' : 'fits' },
    foreseen: { n: foreseen.length, hit: foreseen.filter((a) => a.tries.some((t) => t.failed && alike(t.failed, a.fears, 0.4))).length },
  }
}
/** What to tell somebody who says how sure they are, from how it went when that was said before. */
export function soberly(sure, attempts) {
  const g = calibration(attempts).sure.find((x) => sure >= x.from && sure < x.to)
  return g && ['too sure', 'not sure enough'].includes(g.word) ? `You are ${sure}% sure. When that was said here before, the first approach worked in ${g.hit} of ${g.n}${g.word === 'too sure' ? ': look for what you have not checked before you build' : ', so it may need less thinking than you give it'}` : null
}

/* ---------- The abilities, as the records show them ---------- */

/** What counts as success of an ability: [worked, all] from the records, or null where nothing here can tell. */
const SUCCESS = {
  flow: (r) => { const l = r.ended.filter((a) => a.by === 'session'); return [l.filter(first).length, l.length, 'tasks accepted at the first try'] },
  autopilot: (r) => { const l = r.log('autopilot').filter((x) => x.mode !== 'discovery'); return [l.filter((x) => x.done > 0).length, l.length, 'runs that kept at least one task'] },
  reasoning: (r) => { const l = r.ended.filter((a) => a.level && a.level !== 'direct'); return [l.filter(first).length, l.length, 'tasks thought through that worked at the first try'] },
  memory: (r) => { const n = (k) => r.lessons.reduce((s, l) => s + (l.usage?.[k] ?? 0), 0); return [n('helped'), n('helped') + n('misled'), 'lessons that helped, of those somebody judged'] },
  discovery: (r) => { const l = r.attempts.filter((a) => a.idea && ['done', 'rejected', 'blocked'].includes(a.state)); return [l.filter((a) => a.state === 'done').length, l.length, 'ideas that held when somebody began'] },
  judgement: (r) => { const l = r.attempts.filter((a) => a.large && a.state === 'done'); return [l.filter((a) => a.useful?.seen).length, l.length, 'larger ideas whose use was seen'] },
  context: (r) => { const l = r.ended.filter((a) => a.reading?.changed >= 2); return [l.filter((a) => a.reading.hit / a.reading.changed >= 0.5).length, l.length, 'reading lists that named half of the changed files'] },
  agents: (r) => { const l = r.log('pieces'); return [l.filter((p) => p.result === 'accepted').length, l.length, 'pieces accepted'] },
  experiments: (r) => { const l = r.log('experiments'); return [l.filter((e) => e.verdict !== 'inconclusive').length, l.length, 'experiments with an answer'] },
  evaluation: (r) => { const l = r.ended.filter((a) => a.probe?.tried >= 3); return [l.filter((a) => a.probe.caught / a.probe.tried >= 0.8).length, l.length, 'tasks whose checks noticed most deliberate mistakes'] },
}
/** shown: the range lies high. weak: it lies low. mixed: in between or wide. unproven: too few to say, or used without a measure. */
const word = (hit, n) => { const [low, high] = between(hit, n); return n < FEW ? 'unproven' : low >= 0.6 ? 'shown' : high <= 0.6 ? 'weak' : 'mixed' }
/**
 * The system about itself, made anew from the records each time, so that it cannot be older than they are.
 * "ready" says that a part is there. Only "standing" says what it has shown, and only here.
 */
export function selfModel(cwd = ROOT, c = config()) {
  const attempts = lastOf(readLog('attempts', cwd))
  const cache = {}
  const r = { attempts, ended: endedOf(attempts), lessons: lessons(cwd, c), log: (n) => cache[n] ??= readLog(n, cwd) }
  const parts = capabilities(cwd, c).list.map((p) => {
    const [hit, n, what] = SUCCESS[p.id]?.(r) ?? [0, 0, null]
    const standing = p.state === 'not installed' ? 'not installed' : what && n ? word(hit, n) : 'unproven'
    return { id: p.id, name: p.name, needs: p.needs, used: p.used, state: p.state, standing, ...(what ? { hit, n, what, range: between(hit, n).map(round) } : {}), unknown: p.uncertain }
  })
  // An ability stands on others: what is weak below is said above.
  for (const p of parts) { const low = p.needs.filter((id) => parts.find((x) => x.id === id)?.standing === 'weak'); if (low.length) p.restsOn = low }
  const kinds = [...new Set(r.ended.map((a) => a.kind))].map((kind) => [kind, r.ended.filter((a) => a.kind === kind)]).map(([kind, l]) => ({ kind, hit: l.filter(first).length, n: l.length, range: between(l.filter(first).length, l.length).map(round), standing: word(l.filter(first).length, l.length), minutes: median(l.map((a) => a.minutes ?? 0)) })).sort((a, b) => b.n - a.n)
  const failed = attempts.flatMap((a) => (a.tries ?? []).filter((t) => t.failed).map((t) => ({ task: a.id, kind: a.kind, did: short(t.did, 100), failed: short(t.failed, 100) }))).slice(-10)
  const ways = methods(attempts, c).filter((m) => m.tasks >= 3 && ['improved', 'worse'].includes(m.compared)).map(({ kind, way, tasks, compared, why }) => ({ kind, way, tasks, compared, why }))
  return { tasks: r.ended.length, parts, kinds, ways, failed, calibration: calibration(attempts), untried: parts.filter((p) => p.standing === 'unproven').map((p) => p.id) }
}
/** For the beginning of a task: only what should change how it is done. */
export function known(kind, attempts) {
  const l = endedOf(attempts).filter((a) => a.kind === kind)
  const hit = l.filter(first).length
  return word(hit, l.length) === 'weak' ? `Work of the kind "${kind}" is a weakness here: ${hit} of ${l.length} worked at the first try. Say how you would notice early that the approach is wrong` : null
}
export function selfText(m) {
  const row = (p) => `  ${p.name}: ${p.n ? `${p.hit} of ${p.n} ${p.what} (true share between ${percent(p.range[0])} and ${percent(p.range[1])})` : p.used ? `used ${p.used} times, success not measured` : 'never used here'}${p.restsOn ? `; rests on ${p.restsOn.join(', ')}, which is weak` : ''}`
  const group = (title, standing) => { const l = m.parts.filter((p) => p.standing === standing); return l.length ? `${title}\n${l.map(row).join('\n')}` : '' }
  const cal = m.calibration
  return [
    `From ${m.tasks} finished task(s). "Unproven" is no fault: nobody knows yet.`,
    group('Shown', 'shown'), group('Weak', 'weak'), group('Mixed, or too wide to say', 'mixed'), group('Unproven', 'unproven'), group('Not installed', 'not installed'),
    m.kinds.length ? `By kind of work\n${m.kinds.slice(0, 8).map((k) => `  ${k.kind}: ${k.hit} of ${k.n} at the first try, ${k.standing}; half take more than ${k.minutes} min`).join('\n')}` : '',
    m.ways.length ? `Ways that did differently (a sign, no proof)\n${m.ways.slice(0, 6).map((w) => `  ${w.kind}, ${w.way}: ${w.compared} in ${w.tasks} tasks; ${w.why}`).join('\n')}` : '',
    m.failed.length ? `Approaches that failed\n${m.failed.slice(-4).map((f) => `  ${f.did} -> ${f.failed}`).join('\n')}` : '',
    `Foretold and come\n${[...cal.sure.map((g) => `  said ${percent(g.told)} sure: ${g.hit} of ${g.n} worked at the first try, ${g.word}`), cal.time.n ? `  time: half took more than ${percent(cal.time.ratio)} of what was expected (${cal.time.n} tasks), ${cal.time.word}` : ''].filter(Boolean).join('\n') || '  nothing yet: begin a task with --sure <per cent>'}`,
  ].filter(Boolean).join('\n\n')
}
