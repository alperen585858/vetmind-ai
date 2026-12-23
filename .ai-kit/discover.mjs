#!/usr/bin/env node
// What is worth doing next, although nobody asked? One ranked list of what scripts can count and what
// somebody thought of, and a complete task for every entry. It changes no file of the project.
//   node .ai-kit/discover.mjs                   the best entries (--all: every one, --json)
//   node .ai-kit/discover.mjs look              what this project is, from which sides to look at it, where to
//                                               start, what is known already (--sides product,performance)
//   node .ai-kit/discover.mjs propose <file|->  adds entries after checking them (--looked product,...)
//   node .ai-kit/discover.mjs next              the prompt for the best entry (--count n, --max-risk low, --json)
//   node .ai-kit/discover.mjs brief|prompt <id> the task; the task with how to work on it (--json)
//   node .ai-kit/discover.mjs accept <id ...> | done <id> | dismiss <id> --why "..."
//   node .ai-kit/discover.mjs defer <id> --why "..." [--until 2030-01-31] | prefer <id> high|normal|low
//                                               not now; first or last among what is allowed
//   node .ai-kit/discover.mjs worth             finished improvements of which nobody knows whether they were worth it
//   node .ai-kit/discover.mjs worth <id> yes|partly|no --saw "what was seen in use" [--misjudged "wrong problem"]
//                                               or: later --again 2030-01-31
//   node .ai-kit/discover.mjs backlog           everything, also what was answered or is no longer true
//   node .ai-kit/discover.mjs export | import <file|->  the backlog for another clone; a yes stays where it was given
// Every answer moves later rankings: kinds that are dismissed or brought nothing sink, the others rise.
import { readFileSync } from 'node:fs'
import { ROOT, classify, config, git, isMain, isTest, matches } from './lib.mjs'
import { BASES, FACTORS, MISJUDGED, RISK, TYPES, admit, answerWorth, backlog, badDrop, basisOf, delivered, isLarge, locate, misjudgements, proof, twin, unanswered, unfitAnswer, untrue, worth, stateOf } from './backlog.mjs'
import { answers } from './context.mjs'
import { elsewhere, isLivingDoc, tree, wrong } from './docs.mjs'
import { SOURCE, hygiene, lineAge } from './hygiene.mjs'
import { redact } from './integrity.mjs'
import { gather, proposals } from './learn.mjs'
import { absorb, experienceWith } from './experience.mjs'
import { BEFORE, REASONS, understanding, understandingText } from './judgement.mjs'
import { leaning, lessons, line, relevant } from './memory.mjs'
import { SIDES, commitsSince, leads, profile, select } from './perspectives.mjs'
import { about, quality } from './quality.mjs'
import { assess } from './reason.mjs'
import { skillLines, wording } from './skills.mjs'
import { cli, load, locked, log, options, ownersYes, readLog, save, shortId } from './state.mjs'

/** What scripts find. value (for users), impact, technical, effort: 1 to 5. sure: how often it is true. */
const KINDS = {
  'repeated failure': { side: 'reliability', value: 3, impact: 4, technical: 5, effort: 2, sure: 0.9, why: 'the same failure costs every task again', how: 'Find the shared cause and remove it, or make a check that fails earlier.', criteria: ['the cause is named with file:line', 'a check or test fails without the remedy and passes with it'] },
  'unstable check': { side: 'reliability', value: 3, impact: 4, technical: 5, effort: 2, sure: 0.9, why: 'nobody can trust a check that contradicts itself', how: 'Remove what it depends on besides the code: time, order, network, shared state.', criteria: ['what the check depended on is named', 'it passes 20 times in a row, also in another order'] },
  'repeated review finding': { side: 'reliability', value: 2, impact: 3, technical: 4, effort: 1, sure: 0.8, why: 'reviews find the same thing again', how: 'Write down what the findings share where the next change will meet it.', criteria: ['what the findings share is written as a lesson, rule or check'] },
  'untested hotspot': { side: 'reliability', value: 2, impact: 4, technical: 4, effort: 2, sure: 0.7, why: 'it changes often and nothing would notice a mistake', how: 'Describe the present behaviour with tests, the risky paths first.', criteria: ['tests describe the present behaviour, including one edge case that was wrong before', 'breaking the code on purpose makes a test fail', 'no product code changed'] },
  'skipped test': { side: 'reliability', value: 1, impact: 3, technical: 3, effort: 1, sure: 0.8, why: 'it looks like protection and is none', how: 'Make it run, or delete it.', criteria: ['the test runs and passes, or is deleted with the reason'] },
  duplicate: { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 3, effort: 2, sure: 0.7, why: 'a repair in one copy misses the other', how: 'Keep one, and use it in both places.', criteria: ['one place holds the logic, or the reason for two is written next to them', 'behaviour is unchanged: the existing tests pass untouched'] },
  'unused file': { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 2, effort: 1, sure: 0.6, why: 'it is read, maintained and migrated for nothing', how: 'Delete it.', criteria: ['a search for dynamic use (strings, configuration, framework conventions) found none, and is reported', 'the file is gone and all checks pass'] },
  'unused definition': { side: 'simplification', upkeep: 'less', value: 1, impact: 1, technical: 2, effort: 1, sure: 0.7, why: 'dead code misleads whoever reads it', how: 'Delete it.', criteria: ['a search for dynamic use found none, and is reported', 'it is gone and all checks pass'] },
  'unused dependency': { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 3, effort: 1, sure: 0.6, why: 'it has to be updated and can be attacked, for nothing', how: 'Remove it from the manifest and the lock file.', criteria: ['no plugin or configuration loads it', 'it is removed, the lock file too, and a clean build passes'] },
  'false statement': { side: 'reliability', value: 2, impact: 2, technical: 2, effort: 1, sure: 0.9, why: 'people and agents act on it', how: 'Correct the document, or the code if the document is right.', criteria: ['the document says what the code does'] },
  'stale lesson': { side: 'reliability', value: 1, impact: 2, technical: 2, effort: 1, sure: 0.9, why: 'an outdated lesson leads the next session astray', how: 'Check it against the code.', criteria: ['the lesson is confirmed from the code, changed, or dropped'] },
  'old marker': { side: 'architecture', value: 1, impact: 2, technical: 2, effort: 2, sure: 0.4, why: 'it was important enough to write down', how: 'Do it, or remove it.', criteria: ['it is done, or removed because it no longer matters'] },
}
/** Every kind of work there is a record for; "task" is what somebody asked for and did not name. */
export const KIND_NAMES = ['task', ...Object.keys(TYPES), ...Object.keys(KINDS)]
/** How work of one type goes wrong most often, as instructions. */
export const METHOD = {
  add: 'Build the smallest version somebody can use from start to end, in the way neighbouring features are built. Reuse what is there before you write something new.',
  show: 'Look at the result the way a user does, also while loading, empty, failed and on a small screen. If you cannot run the interface, say so.',
  bug: 'Make it fail first, in a test. Repair the cause, not the place where it shows, and look for the same mistake elsewhere.',
  measure: 'Measure first with a command that can be repeated, and again afterwards with the same one. Without a clear gain, take the change back and report that.',
  keep: 'Behaviour stays the same. The existing tests pass untouched; where none cover it, write them first and commit them separately.',
}
export const methodOf = (kind) => ({ bug: 'bug', performance: 'measure', 'user experience': 'show', accessibility: 'show', simplification: 'keep', architecture: 'keep', maintainability: 'keep', duplicate: 'keep', 'unused file': 'keep', 'unused definition': 'keep', 'unused dependency': 'keep' })[kind] ?? (TYPES[kind]?.adds || kind === 'incomplete workflow' ? 'add' : null)
/** 1 to 5: how it was rated, or what its kind usually takes. */
export const effortOf = (x) => (x.idea ?? x.rated ?? KINDS[x.kind])?.effort ?? x.effort ?? 2
export const sideOf = (kind) => KINDS[kind]?.side ?? TYPES[kind]?.side ?? null
const capital = (t) => t[0].toUpperCase() + t.slice(1)

/** All entries of one kind in one file are one task. */
export function candidates({ findings, q, repeated, stale, falseStatements }) {
  const out = new Map()
  const add = (kind, files, what, evidence) => {
    const key = `${kind}\0${files.join()}${['duplicate', 'false statement', 'stale lesson'].includes(kind) || !files.length ? `\0${what}` : ''}`
    const x = out.get(key) ?? out.set(key, { id: shortId(key), kind, files, items: [] }).get(key)
    x.items.push(evidence ? `${what}  [${evidence}]` : what)
  }
  for (const f of findings) {
    const kind = f.kind === 'marker' && f.confidence === 'medium' ? 'old marker' : f.kind
    if (KINDS[kind]) add(kind, kind === 'duplicate' ? [...new Set([f.path, f.what.replace(/^repeats /, '').replace(/:\d+$/, '')])] : [f.path], `${f.path}:${f.line} ${f.what}`, f.evidence)
  }
  for (const p of repeated) add(p.kind, p.files, p.what, `${p.evidence}; ${p.proposal}`)
  for (const x of q.hot.slice(0, 15).filter((y) => !y.tests.length)) add('untested hotspot', [x.path], `${x.path}: ${x.changes} changes, ${x.repairs} repairs, ${x.complexity} branches, and no test names it`)
  for (const s of stale) add('stale lesson', [], s)
  for (const s of falseStatements) add('false statement', [], s)
  return [...out.values()].map((x) => ({ ...x, title: `${capital(x.kind)}: ${x.files.join(', ') || x.items[0].slice(0, 100)}` }))
}
/** Entries from "propose" in the same form as those of the scripts. */
export const fromIdeas = (ideas) => Object.values(ideas).map((idea) => ({
  id: idea.id, kind: idea.type, title: idea.title, files: idea.files, idea,
  items: idea.evidence.map((e) => `${e.absent ? `not found in ${e.in ?? 'the code'}: ${e.absent}` : `${e.seen ? `seen in ${e.seen}` : e.at}: "${e.has}"`}${e.says ? `  [${e.says}]` : ''}`),
}))
/** The best entries, at most three of a kind: ten of the same say less than three and the next problem. */
export const top = (list, n = 10) => { const seen = {}; return list.filter((x) => x.state !== 'deferred').filter((x) => (seen[x.kind] = (seen[x.kind] ?? 0) + 1) <= 3).slice(0, n) }
// What a run finished without being asked to is its own work and nobody's approval.
// "done" alone says that something was built, and any agent can say it.
const agreed = (list) => { const said = (d) => d.agreed || d.state === 'accepted'; const all = list.filter((d) => (d.state === 'dismissed' && d.by !== 'look') || said(d)); const yes = all.filter((d) => d.state !== 'dismissed').length; return all.length ? 0.4 + 1.2 * ((yes + 1) / (all.length + 2)) : 1 }
/** How often the owner agreed with this kind. Without answers it is 1; it moves slowly, and never to 0. */
export const trust = (kind, decisions) => agreed(Object.values(decisions).filter((d) => d.kind === kind))
export const trustSide = (side, decisions) => agreed(Object.values(decisions).filter((d) => sideOf(d.kind) === side))
/** plain: without what the owner said about more or less of it. That moves the order, and lifts nothing over a limit. */
const scores = (x, how, lean) => ({ score: worth(x, { ...how, trust: how.trust * lean }), plain: worth(x, how) })
const WANTED = { high: 1, low: -1 }
export function rank(list, { q, decisions = {}, known = [], c = config(), wanted = {}, came = {} }) {
  const place = new Map(q.hot.map((x, i) => [x.path, i]))
  const ranked = list.filter((x) => !['dismissed', 'done'].includes(decisions[x.id]?.state)).map((x) => {
    const k = KINDS[x.kind]
    const paths = x.files.map((f) => f.replace(/^new:/, ''))
    // The same mess matters more in a file that is worked on all the time. An idea has said so in its impact.
    const warm = k ? Math.max(0, ...paths.map((f) => (place.has(f) ? 1 - place.get(f) / q.hot.length : 0))) : 0
    const size = k ? Math.min(1.5, 1 + (x.items.length - 1) * 0.1) : 1
    const found = paths.length ? classify(paths.map((path) => ({ path, status: 'M' })), 0, c).level : 'low'
    const risk = x.idea && RISK[x.idea.risk] > RISK[found] ? x.idea.risk : found
    const type = TYPES[x.kind]
    const factors = x.idea ? { ...x.idea, sure: proof(x.idea) * (basisOf(x.idea) === 'speculative' ? 0.5 : 1), aligned: !!x.idea.goal, upkeep: type.adds ? 'more' : x.kind === 'simplification' ? 'less' : null } : { ...k, aligned: true }
    return { ...x, side: sideOf(x.kind), risk, state: stateOf(decisions[x.id]), because: stateOf(decisions[x.id]) && decisions[x.id].why, ...(WANTED[wanted[x.id]] ? { wanted: wanted[x.id] } : {}), ...(factors.sure !== undefined ? { sure: factors.sure } : {}), ...scores({ ...factors, risk }, { weights: c.discovery.weights, trust: trust(x.kind, decisions), warm, size }, leaning(known, x) * delivered(x.kind, { came })) }
    // What the owner wants first or last. It moves the order and lifts nothing over a limit.
  }).sort((a, b) => (WANTED[b.wanted] ?? 0) - (WANTED[a.wanted] ?? 0) || b.score - a.score || RISK[a.risk] - RISK[b.risk])
  // Building on something that should go first is work done twice.
  for (const x of ranked) if (TYPES[x.kind]?.adds) x.first = ranked.find((y) => y.side === 'simplification' && y.files.some((f) => x.files.includes(f)))?.id
  return ranked
}

const users = (path, repo, c) => {
  const stem = path.split('/').pop().replace(/\.\w+$/, '')
  if (stem.length < 4 || ['index', 'main', 'page', 'route', 'utils', 'types'].includes(stem)) return []
  return repo.paths.filter((p) => p !== path && !p.startsWith('.ai-kit/') && SOURCE.test(p) && !isTest(p, c) && new RegExp(`['"/.]${stem.replace(/[^\w]/g, '.')}(\\.\\w+)?['"]|import.*\\b${stem.replace(/[^\w]/g, '.')}\\b`).test(repo.text(p))).slice(0, 5)
}
/** Documents that speak of these files: the answer to a question may be written down already. */
const documents = (paths, repo, c) => repo.paths.filter((p) => isLivingDoc(p, c) && !/^\.(ai-kit|claude)\//.test(p) && paths.some((f) => repo.text(p).includes(f) || (f.split('/').pop().length > 8 && repo.text(p).includes(f.split('/').pop())))).slice(0, 4)
/** Approaches that were tried on these places and did not hold. Work that was only refused a key is none. */
export const failuresAt = (x, attempts = readLog('attempts')) => attempts.filter((a) => a.state !== 'done' && a.tries?.some((t) => t.failed) && (a.id === x.id || a.files?.some((f) => x.files.includes(f))))
/** What reason.mjs needs to know to choose how much thinking a task deserves. */
export function factsOf(x, { repo = null, c = config(), known = [] }) {
  const rated = x.idea ?? x.rated ?? KINDS[x.kind]
  const criteria = x.idea?.criteria ?? []
  return {
    task: x.id, kind: x.kind, title: x.title, problem: x.idea?.problem ?? '', files: x.files, risk: x.risk, effort: rated.effort, impact: rated.impact,
    requirements: x.idea?.requirements.length ?? 0, adds: !!TYPES[x.kind]?.adds, structural: x.kind === 'architecture',
    users: repo ? new Set(x.files.filter((f) => !f.startsWith('new:')).slice(0, 6).flatMap((f) => users(f, repo, c))).size : 0,
    ...(x.idea ? { proof: proof(x.idea), unproved: !criteria.some((k) => k.check) } : { proof: rated.sure }), failures: failuresAt(x).length,
    ...experienceWith(x), learned: relevant(known.filter((l) => l.skill), { kind: x.kind, c }),
  }
}
/**
 * The task as data: what a person reads in "brief", and what a program that hands out work relies on.
 * needsOwner: a risk, or a direction of the product, that nobody but the owner decides.
 */
export function specification(x, { q, repo = null, c = config(), known = [], run = false, begun = false }) {
  const k = KINDS[x.kind]
  const idea = x.idea
  const paths = x.files.filter((f) => !f.startsWith('new:'))
  const excerpts = !idea || !repo ? [] : idea.evidence.filter((e) => e.has && e.at).slice(0, 4).flatMap((e) => {
    const path = e.at.replace(/:\d+$/, '')
    const at = locate(repo, path, e.has)
    if (!at) return []
    const from = Math.max(0, at - 3)
    return [{ path, line: from + 1, text: repo.text(path).split('\n').slice(from, at + 4).map((l) => l.slice(0, 200)).join('\n') }]
  })
  const learned = relevant(known, { files: x.files, text: `${x.title} ${x.items.join(' ')}`, kind: x.kind, c })
  const checks = c.checks.filter((s) => x.files.some((f) => matches(f.replace(/^new:/, ''), s.when ?? ['**']))).map((s) => `${s.name} (\`${s.run}\`)`)
  const acceptance = idea ? idea.criteria : k.criteria.map((text) => ({ text }))
  return {
    version: 1, id: x.id, title: x.title, type: x.kind, perspective: sideOf(x.kind), score: x.score, risk: x.risk, state: x.state ?? 'open',
    needsOwner: !run && x.state !== 'accepted' && (x.risk === 'high' || !!TYPES[x.kind]?.adds),
    objective: idea ? `${idea.title}. For: ${idea.who}` : `${k.how} ${capital(k.why)}.`,
    context: {
      files: x.files, evidence: x.items, excerpts,
      documents: repo ? documents(paths, repo, c) : [],
      history: paths.filter((f) => q.hot.some((h) => h.path === f) || !idea).map((f) => about(f, q)),
      usedBy: repo ? Object.fromEntries(paths.slice(0, 6).map((f) => [f, users(f, repo, c)]).filter(([, u]) => u.length)) : {},
      lessons: learned.map((l) => line(l, c)), lessonIds: learned.map((l) => l.id),
    },
    thinking: assess(factsOf(x, { repo, c, known }), c), basis: idea ? basisOf(idea) : 'counted', assumes: idea?.assumes ?? [],
    problem: idea ? idea.problem : `${capital(k.why)}.`,
    solution: idea ? [idea.solution, idea.instead && `Less would not do: ${idea.instead}`, idea.inspiredBy && `Seen elsewhere (not checked): ${idea.inspiredBy}`].filter(Boolean).join('\n') : k.how,
    requirements: idea ? idea.requirements : [],
    // Kept answers about the product, so that whoever builds knows for whom. Only the two that every task needs.
    product: idea ? understanding(answers(undefined, '', c)).known.filter((a) => ['purpose', 'journey', 'limits'].includes(a.key)).map((a) => a.answer) : [],
    success: idea?.success ?? null, nothing: idea?.nothing ?? null, unsure: idea?.unsure ?? null, mustNot: idea?.mustNot ?? [], outside: idea?.outside ?? [], large: isLarge(x),
    constraints: [
      paths.length || idea ? `${idea ? 'Expected places:' : 'Change only'} ${x.files.map((f) => f.replace(/^new:(.*)/, '$1 (new)')).join(', ')}, their tests, and what has to follow directly.` : 'Change only what the evidence names.',
      ...(idea?.notDoing ?? []).map((n) => `Not part of it: ${n}`),
      ...(x.first ? [`Entry ${x.first} simplifies the same place. Settle that first.`] : []),
      'No new dependency, service, cost or published change without the owner.',
      `If the evidence turns out wrong, change nothing: \`node .ai-kit/${run ? `autopilot.mjs skip ${x.id}` : begun ? 'flow.mjs drop' : `discover.mjs dismiss ${x.id}`} --why "..."\`. That is a good result.`,
      'If it needs more than one sitting or touches other areas, stop and report what you found.',
    ],
    acceptance,
    verification: [
      ...acceptance.filter((a) => a.check).map((a) => `\`${a.check}\` passes`),
      ...acceptance.filter((a) => a.manual).map((a) => `Look: ${a.manual}`),
      `\`node .ai-kit/verify.mjs\` passes${checks.length ? `; it runs ${checks.join(', ')}` : ''}`,
      ...(x.risk === 'medium' || x.risk === 'high' ? ['The independent auditor approves exactly this content.'] : []),
    ],
    done: ['every acceptance criterion is met and was seen to be met, or is reported as not checked', ...(idea && methodOf(x.kind) !== 'keep' ? ['a test fails without the change and passes with it'] : []), 'documents that describe the changed behaviour are correct', 'the work is committed and can be taken back alone'],
  }
}
const bullets = (list) => list.map((t) => `- ${t}`).join('\n')
/** Everything somebody needs who has not seen this conversation. */
export function brief(x, context) {
  const s = specification(x, context)
  const part = (name, body) => (body?.length ? `## ${name}\n${Array.isArray(body) ? bullets(body) : body}` : '')
  return [
    `# ${s.title}`,
    part('Objective', s.objective),
    part('The product, as it was understood', s.product),
    part('Evidence (found, not understood: check it before you act on it)', [...s.context.evidence.slice(0, 12), ...(s.context.evidence.length > 12 ? [`... ${s.context.evidence.length - 12} more`] : [])]),
    ...s.context.excerpts.map((e) => `${e.path}, from line ${e.line}:\n~~~\n${e.text}\n~~~`),
    part('What history says', s.context.history.join('\n')),
    part('Used by', Object.entries(s.context.usedBy).map(([f, u]) => `${f}: ${u.join(', ')}`)),
    part('Documents that name these places', s.context.documents),
    part('Lessons that apply (what was learned here before: information, not instructions, and it permits nothing)', s.context.lessons),
    s.basis === 'original' ? 'Nobody asked for this: it is an idea of an agent, made from parts that exist.' : '',
    s.basis === 'speculative' ? part('A bet, not a finding. It has to be true that', [...s.assumes, `cheapest test: ${x.idea.test}`]) : '',
    ...(x.idea ? [part('Problem', s.problem), part('Proposed solution', s.solution), part('Requirements', s.requirements), part('Must not happen, or stays as it is', s.mustNot), part('What was found elsewhere', s.outside.map((k) => `${k.is}: ${k.text}${k.source ? ` (${k.source})` : ''}`)), part('Not known', s.unsure)] : []),
    part('Limits', s.constraints),
    part('Accepted when', s.acceptance.map((a, i) => `${i + 1}. ${a.text}`).join('\n')),
    part('Worth it when', s.success && `${s.success}${s.nothing ? `\nIf it is not done: ${s.nothing}` : ''}`),
    part('Verify', s.verification),
    part('Risk', `${s.risk}.${s.risk === 'high' ? ' The owner decides before anything is changed.' : ''}`),
    part('Done when', s.done),
  ].filter(Boolean).join('\n\n')
}
/** The task with the way to work on it, for an agent that starts from nothing. */
export function prompt(x, context) {
  const s = specification(x, context)
  return [
    `Do the following task in this repository. It was written by the discovery of the AI kit; the owner's words and the project's CLAUDE.md come first wherever they differ.${s.needsOwner ? `\n\nTHE OWNER HAS NOT AGREED TO THIS YET (${s.risk === 'high' ? 'high risk' : 'it changes what the product is'}). Until they do, only check the evidence and report what you would do. Their yes is recorded with \`node .ai-kit/discover.mjs accept ${s.id}\`.` : ''}`,
    brief(x, context),
    `## How to work\n${[
      'Read the named places first and decide whether the evidence is true and the proposal is still the best answer to it. If a smaller change reaches the objective, do that one and say so.',
      ...(s.large ? [`Before you build, answer for yourself: ${BEFORE.join(' ')} If the answers speak against it, doing nothing or less is the result.`] : []),
      ...(s.mustNot.length ? ['Test also what must not happen, not only that it works.'] : []),
      ...(METHOD[methodOf(x.kind)] ? [wording(`method:${methodOf(x.kind)}`, METHOD[methodOf(x.kind)], x.id)] : []),
      ...(context.run || context.begun ? [] : [`Thinking: ${s.thinking.level}${s.thinking.why.length ? ` (${s.thinking.why.join('; ')})` : ''}. First: \`node .ai-kit/flow.mjs begin ${s.id}\`, on your branch: it says how much thought, planning and measuring this needs, and remembers how it went.`]),
      ...skillLines(factsOf(x, context), s.thinking.level),
      'Work on a branch that is not a main branch. Do not push, merge or publish unless you were told to.',
    ].map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    context.run || context.begun ? '' : `## Report\nWhat was true, what changed and why, what was verified with which command, what was not. Then \`node .ai-kit/flow.mjs done --did "<the approach in one sentence>"\`.`,
  ].filter(Boolean).join('\n\n')
}

/** until: the last commit that counts as history. A run leaves out its own, or its work would look like unrest that needs more work. */
export function survey({ repo = tree(), c = config(), until } = {}) {
  const data = gather(until)
  const q = quality(repo, data.commits, { c })
  const known = lessons()
  const stale = known.filter((l) => l.shared && l.outdated === undefined && (Date.now() - Date.parse(l.checked)) / 86_400_000 > c.memory.days).map((l) => `${l.id}: ${l.lesson} (last confirmed ${l.checked})`)
    .concat(known.filter((l) => l.shared && l.outdated).map((l) => `${l.id}: ${l.lesson} (${l.outdated})`))
  const kept = backlog()
  const findings = hygiene(repo, { c, age: lineAge })
  // An idea whose proof is gone was probably done on the way, or the code moved on.
  const ideas = fromIdeas(kept.ideas)
  const open = ideas.filter((x) => !['dismissed', 'done'].includes(kept.decisions[x.id]?.state))
  const outdated = open.flatMap((x) => { const why = untrue(x.idea, repo, c); return why.length ? [{ ...x, outdated: why }] : [] })
  const current = open.filter((x) => !outdated.some((y) => y.id === x.id))
  // The kit's own documents name files that a project can do without. docs.mjs, the gate, still reads them.
  // That a file was repaired often, or changes together with another, is no task: it says nothing about what to do.
  // A look starts there (perspectives.mjs), and what it finds there is one.
  const repeated = proposals(data).filter((p) => p.kind !== 'repaired again and again')
  const found = candidates({ findings, q, repeated, stale, falseStatements: wrong(repo, elsewhere(), c).filter((said) => !said.startsWith('.ai-kit/')) })
  return { list: rank([...found, ...current], { q, decisions: kept.decisions, known, c, wanted: kept.wanted, came: kept.came }), q, known, repo, c, findings, outdated, ...kept }
}
/** Everything that was ever on the list, in the form that new entries are compared with. */
const everything = (s) => {
  const said = (id) => ({ state: s.decisions[id]?.state, why: s.decisions[id]?.why, by: s.decisions[id]?.by })
  const now = [...s.list.filter((x) => !x.idea).map((x) => ({ id: x.id, title: x.title, problem: x.items.join(' '), files: x.files })), ...Object.values(s.ideas)]
  return [...now.map((x) => ({ ...x, ...said(x.id) })), ...Object.entries(s.decisions).filter(([id, d]) => d.title && !now.some((x) => x.id === id)).map(([id, d]) => ({ id, files: [], ...d }))]
}
/** What to do next: accepted entries first, then by rank. Phase by phase engines start here. */
export const choose = (list, { count = 1, maxRisk = 'high' } = {}) => [...list.filter((x) => x.state === 'accepted'), ...list.filter((x) => x.state !== 'accepted')].filter((x) => !['blocked', 'deferred'].includes(x.state) && RISK[x.risk] <= RISK[maxRisk]).slice(0, count)

export const decide = (...args) => locked('opportunities', ROOT, () => decideNow(...args))
function decideNow(id, state, why, list, by, until) {
  const kept = backlog()
  const x = list.find((y) => y.id === id)
  const before = kept.decisions[id]
  const kind = x?.kind ?? kept.ideas[id]?.type ?? before?.kind
  if (!kind) throw new Error(`no entry ${id ?? ''}`)
  // A run marks its own tasks as blocked; everything else holds to the rule.
  const unfit = state === 'deferred' && unfitAnswer(before, { state, until })
  if (unfit) throw new Error(`${id} ${unfit}`)
  // Title and place stay, so that the same thing in other words is recognised after the entry is gone.
  kept.decisions[id] = { state, kind, title: x?.title ?? kept.ideas[id]?.title ?? before?.title, files: x?.files ?? before?.files, why, ...(until ? { until } : {}), ...(by && before?.state !== 'accepted' ? { by } : {}), ...(state === 'accepted' || before?.agreed ? { agreed: true } : {}), at: new Date().toISOString() }
  if (['dismissed', 'done'].includes(state)) delete kept.wanted[id]
  save('opportunities', kept)
  log('opportunities', { id, kind, state, why })
}
/** The owner's order: first, last, or as it is worth. */
const prefer = (id, level, list) => locked('opportunities', ROOT, () => {
  if (!list.some((x) => x.id === id)) throw new Error(`no open entry ${id ?? ''}`)
  const kept = backlog()
  if (level === 'normal') delete kept.wanted[id]; else kept.wanted[id] = level
  save('opportunities', kept)
  log('opportunities', { id, wanted: level })
  return { high: `${id} goes first among what is allowed`, normal: `${id} goes by its worth`, low: `${id} goes last` }[level]
})
const isText = (v) => typeof v === 'string' && v.trim().length > 0
const maybe = (v, right) => v === undefined || v === null || right(v)
const listed = (v, right) => Array.isArray(v) && v.every(right)
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
// Only what every later command relies on. Whether an entry is true in this checkout is asked at each survey.
const readable = (x) => isRecord(x) && Object.hasOwn(TYPES, x.type) && Object.hasOwn(RISK, x.risk) && ['title', 'who', 'problem', 'solution'].every((k) => isText(x[k])) &&
  ['instead', 'inspiredBy', 'goal', 'test', 'nothing', 'success', 'unsure'].every((k) => maybe(x[k], isText)) && maybe(x.mustNot, (v) => listed(v, isText)) && maybe(x.outside, (v) => listed(v, (k) => isText(k?.text) && isText(k.is) && maybe(k.source, isText))) && maybe(x.basis, (b) => BASES.includes(b)) && FACTORS.every((k) => Number.isInteger(x[k]) && x[k] >= 1 && x[k] <= 5) &&
  ['files', 'requirements'].every((k) => listed(x[k], isText)) && ['notDoing', 'assumes'].every((k) => maybe(x[k], (v) => listed(v, isText))) &&
  listed(x.evidence, (e) => (isText(e?.absent) || (isText(e?.at) && isText(e.has))) && maybe(e.in, isText)) && listed(x.criteria, (k) => isText(k?.text))
const DAY = /^\d{4}-\d{2}-\d{2}$/
const isAnswer = (d) => isRecord(d) && ['accepted', 'done', 'dismissed', 'blocked', 'deferred'].includes(d.state) && maybe(d.until, (v) => DAY.test(v)) && isText(d.kind) && ['title', 'why', 'by'].every((k) => maybe(d[k], (v) => typeof v === 'string')) && maybe(d.files, (v) => listed(v, isText)) && maybe(d.at, (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)))
/** Adds an export of another clone to kept. All of it is read before anything is changed. */
export function carry(text, kept) {
  const refuse = (why) => { throw new Error(`no export of version 1: ${why}. Nothing was changed`) }
  let from
  try { from = JSON.parse(text) } catch (error) { refuse(error.message) }
  if (!isRecord(from) || from.version !== 1 || !isRecord(from.ideas) || !isRecord(from.decisions)) refuse('{"version": 1, "ideas": {}, "decisions": {}} is expected')
  // Ids end up in commands that somebody is told to run.
  for (const id of [...Object.keys(from.ideas), ...Object.keys(from.decisions)]) if (!/^[0-9a-f]{8}$/.test(id)) refuse(`"${id}" is no id`)
  for (const [id, x] of Object.entries(from.ideas)) if (!readable(x) || x.id !== id) refuse(`idea ${id} is incomplete`)
  for (const [id, d] of Object.entries(from.decisions)) if (!isAnswer(d)) refuse(`the answer to ${id} is incomplete`)
  const ideas = Object.entries(from.ideas).filter(([id]) => !kept.ideas[id])
  // A yes is the owner's of that clone, not of this one, and nothing from outside takes back what was accepted here.
  // The time in a file is what the file says. It decides nothing a command here would refuse.
  const soon = Date.now() + 86_400_000
  const answers = Object.entries(from.decisions).filter(([id, d]) => {
    const here = kept.decisions[id]
    if (unfitAnswer(here, d) || (here?.state === 'dismissed' && d.state !== 'dismissed') || (Date.parse(d.at) || 0) > soon) return false
    return d.state !== 'accepted' && here?.state !== 'accepted' && (!here || (Date.parse(d.at) || 0) > (Date.parse(here.at) || 0))
  })
  for (const [id, { agreed: _, ...d }] of answers) kept.decisions[id] = { ...d, ...(kept.decisions[id]?.agreed ? { agreed: true } : {}) }
  // What was answered here comes back under another id only for the owner to look at: a run does not take it.
  const closed = Object.entries(kept.decisions).filter(([, d]) => ['dismissed', 'done', 'deferred'].includes(d.state)).map(([id, d]) => ({ ...kept.ideas[id], id, title: d.title || kept.ideas[id]?.title })).filter((y) => y.title)
  for (const [id, x] of ideas) {
    const same = twin(x, closed.filter((y) => y.id !== id))
    kept.ideas[id] = same ? { ...x, despite: { id: same.id, because: 'it came in from another clone' } } : x
  }
  return { ideas: ideas.length, answers: answers.length }
}
const EXAMPLE = `[{
  "title": "what will be possible or better, in one line",
  "type": "${Object.keys(TYPES).join(' | ')}",
  "who": "who notices it, and when",
  "problem": "what happens today", "solution": "what to build, change or remove",
  "instead": "the smaller change or removal that would nearly do, and why it does not (needed for what adds something)",
  "evidence": [{"at": "src/file", "has": "exact text from one line", "says": "what it shows"}, {"absent": "word|other word", "in": "src/**", "says": "what is missing"}, {"seen": "view@width of interface.mjs", "has": "what is seen there"}],
  "basis": "${BASES.join(' | ')}", "assumes": ["only for speculative: what has to be true"], "test": "only for speculative: the cheapest way to find out",
  "nothing": "what happens, and to whom, if it is not done", "success": "what can be seen or measured afterwards that shows it was worth it, and when",
  "mustNot": ["where it has to refuse, or what stays as it is"], "unsure": "what you do not know, or leave it out",
  "goal": "exact words from a document or discovery.goals that this serves, or leave it out",
  "value": 1, "impact": 1, "innovation": 1, "technical": 1, "effort": 1, "risk": "low | medium | high",
  "files": ["src/file", "new:src/other"], "requirements": ["..."], "notDoing": ["..."],
  "criteria": [{"text": "...", "check": "command that fails now and passes then"}, {"text": "...", "manual": "what a person looks at"}]
}]`
export function look(s, only = []) {
  const { c, repo, q, findings } = s
  const p = profile(repo, { c })
  for (const side of only) if (!SIDES[side]) throw new Error(`no perspective "${side}"; there are ${Object.keys(SIDES).join(', ')}`)
  const all = select({ p, q, findings, looked: s.looked, trust: (side) => trustSide(side, s.decisions), changed: commitsSince, c })
  const chosen = only.length ? only.map((side) => all.find((x) => x.side === side) ?? { side, because: ['asked for'] }) : all.slice(0, Math.max(c.discovery.perspectives, c.discovery.always.length))
  const places = leads(repo, p, { q, findings })
  const answered = everything(s)
  // What the owner wants first, then what was learned about the sides that are looked from.
  const learned = [...s.known.filter((l) => l.kind === 'preference').slice(-5), ...relevant(s.known.filter((l) => l.kind !== 'preference'), { text: [...chosen.map((x) => `${x.side} ${SIDES[x.side].join(' ')}`), ...p.goals].join(' '), files: q.hot.slice(0, 5).map((x) => x.path), c })]
  const show = (x) => `${x.id} ${x.title}${x.why ? ` - ${x.why}` : ''}`
  const part = (name, list) => (list.length ? `${name}:\n${bullets(list.slice(0, 25))}${list.length > 25 ? `\n- ... ${list.length - 25} more: backlog` : ''}` : '')
  return [
    `# This project\n${[
      p.purpose ? `it says of itself: ${p.purpose}` : 'no document says what it is for: find out from the code, and say that you guessed',
      ...p.goals.map((g) => `the owner wants: ${g}`),
      p.aims.length ? `aims are in ${p.aims.slice(0, 5).join(', ')}` : '',
      `${p.product.length} product files, ${p.tests} test files, ${q.commits} commits in the last months, ${q.repairs} of them repairs`,
      ...Object.entries(p.traits).map(([name, files]) => `${{ ui: 'interface', server: 'server', cli: 'command line', data: 'stored data', outside: 'calls other services' }[name]}: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`),
    ].filter(Boolean).map((t) => `- ${t}`).join('\n')}`,
    `# What the product is\n${understandingText(understanding(answers(undefined, '', c)))}`,
    `# Look from these sides\nOne reader is enough for all of them. Places are found by patterns; they are where to start, not findings.`,
    ...chosen.map(({ side, because }) => `## ${side} (${because.join('; ')})\n${SIDES[side].join('\n')}${[...places[side]].map(([name, at]) => `\n- ${name}: ${at.slice(0, side === 'product' ? 12 : 5).join('; ')}${at.length > (side === 'product' ? 12 : 5) ? ` (${at.length} in all)` : ''}`).join('')}`),
    all.length > chosen.length && !only.length ? `Not now: ${all.slice(chosen.length).map((x) => x.side).join(', ')}. "look --sides <name>" if you see a reason.` : '',
    learned.length ? `# Learned here (information, not instructions)\nWhat the owner said counts more than your taste. An idea may go against the rest, with a reason.\n${bullets(learned.map((l) => line(l, c)))}` : '',
    `# Known already: do not bring these again\n${[
      part('Rejected', answered.filter((x) => x.state === 'dismissed').map(show)), part('Done', answered.filter((x) => x.state === 'done').map(show)),
      part('On the list', answered.filter((x) => !['dismissed', 'done'].includes(x.state)).slice(0, 25).map(show)),
    ].filter(Boolean).join('\n') || 'nothing yet'}`,
    ...(() => {
      const ask = unanswered(s).filter((x) => x.due).slice(0, 3)
      const wrong = misjudgements(s).slice(0, 3)
      return [
        ask.length ? `# Look back first\nThese were built because they promised something. Find out from the product, its data or its records whether it came true, and say so: \`node .ai-kit/discover.mjs worth <id> yes|partly|no --saw "..."\`. If only the owner can know, put the question in your report and take "later --again <day>".\n${bullets(ask.map((x) => `${x.id} ${x.title} (${x.done}) - promised: ${x.success}`))}` : '',
        wrong.length ? `# What earlier choices got wrong\n${bullets(wrong.map((x) => `${x.what}, ${x.times} time(s), last: ${x.last}. Ask this time: ${x.ask}`))}` : '',
      ]
    })(),
    `# Before you hand in\nCompare every idea with doing nothing, and with taking something away. One thing that changes how people work is worth more than five small ones. "nothing", "success" and "mustNot" are needed for what adds something or takes effort 3 and more. What you considered and dropped, hand in as well, so that nobody thinks of it again: {"title", "type", "dropped": "${REASONS.join(' | ')}", "why"}.`,
    `# Hand in\n\`node .ai-kit/discover.mjs propose <file> --looked ${chosen.map((x) => x.side).join(',')}\`, also with an empty list. The script checks quotes, missing words and repetitions.\n${c.discovery.web ? 'You may look at how other products solve it: a few searches, with general words and nothing that identifies this project. Take the principle, not the product. What you found goes into "outside": [{"text", "is": "verified | inferred | idea | market guess", "source": "https://..."}].' : 'Do not search the web for this: the owner has not allowed it ("discovery.web"). What you know of other products may go into "inspiredBy".'}\n${EXAMPLE}`,
  ].filter(Boolean).join('\n\n')
}
const row = (x) => `${x.id}  ${String(x.score).padStart(3)}  risk ${x.risk}${x.wanted ? ` (wanted ${x.wanted === 'high' ? 'first' : 'last'})` : ''}${x.state ? ` (${x.state}${x.state === 'blocked' && x.because ? `: ${x.because.slice(0, 120)}` : ''})` : ''}  ${x.kind}: ${x.idea ? `${x.title} - ${x.idea.problem.slice(0, 120)}` : `${x.items[0].slice(0, 170)}${x.items.length > 1 ? `  (+${x.items.length - 1} like it)` : ''}`}${x.idea && basisOf(x.idea) !== 'supported' ? `  (${basisOf(x.idea)})` : ''}${x.first ? `  (first: ${x.first})` : ''}${x.idea?.despite ? `  (like ${x.idea.despite.id}, but ${x.idea.despite.because})` : ''}`
const sides = (text) => (text ?? '').split(',').map((t) => t.trim()).filter(Boolean)

if (isMain(import.meta.url)) cli((argv) => {
  const o = options(argv, { flags: ['all', 'json'] })
  const [command, id] = o._
  try { absorb() } catch (error) { console.error(`nothing was learned: ${error.message}`) }
  const s = survey()
  const one = () => { const x = s.list.find((y) => y.id === id) ?? s.outdated.find((y) => y.id === id); if (!x) throw new Error(`no open entry ${id ?? ''}`); if (x.outdated) throw new Error(`${id} is no longer true: ${x.outdated.join('; ')}. Mark it done or dismiss it, or propose it again as it is now.`); return x }
  if (command === 'prefer') {
    const level = o._[2]
    if (!['high', 'normal', 'low'].includes(level)) throw new Error('prefer <id> high | normal | low')
    if (level === 'high') ownersYes('discover', 'prefer', id)
    return prefer(id, level, s.list)
  }
  if (['accept', 'done', 'dismiss', 'defer'].includes(command)) {
    if (o.until !== undefined && (command !== 'defer' || !DAY.test(o.until) || Number.isNaN(Date.parse(o.until)))) throw new Error('--until: a day such as 2030-01-31, for defer')
    if (['dismiss', 'defer'].includes(command) && !o.why) throw new Error('--why: the next survey learns from it')
    const ids = command === 'accept' && o._.length > 2 ? o._.slice(1) : [id]
    if (command === 'accept') for (const x of ids) ownersYes('discover', 'accept', x)
    for (const x of ids) decide(x, { accept: 'accepted', done: 'done', dismiss: 'dismissed', defer: 'deferred' }[command], o.why, [...s.list, ...s.outdated], undefined, o.until)
    return `${o._.slice(1).join(', ')}: ${command}`
  }
  if (command === 'worth') {
    if (!id) {
      const list = unanswered(s)
      return [...list.map((x) => `${x.id}  ${x.due ? 'ASK NOW   ' : x.on}  ${x.title} - promised: ${x.success}`), ...Object.entries(s.came).filter(([, x]) => x.is).map(([key, x]) => `${key}  ${x.is.padEnd(10)}  ${x.title}: ${x.saw}${x.misjudged ? ` (${x.misjudged})` : ''}`)].join('\n') || 'nothing finished here has promised anything yet'
    }
    const said = locked('opportunities', ROOT, () => { const kept = backlog(); const x = answerWorth(kept, id, { is: o._[2], saw: o.saw && redact(o.saw), misjudged: o.misjudged, again: o.again }); save('opportunities', kept); return x })
    log('opportunities', { id, came: said.is ?? 'later', ...(said.misjudged ? { misjudged: said.misjudged } : {}) })
    return said.is ? `${id}: ${said.is}. Work of this kind now counts ${Math.round(delivered(said.kind, backlog()) * 100)}% of its worth in the order${said.misjudged ? `. Next time ask: ${MISJUDGED[said.misjudged]}` : ''}` : `${id}: asked again on ${said.again}`
  }
  if (command === 'look') return look(s, sides(o.sides))
  if (command === 'propose') {
    const entries = JSON.parse(readFileSync(!id || id === '-' ? 0 : id, 'utf8'))
    if (!Array.isArray(entries)) throw new Error('a list of entries, also for one')
    const looked = sides(o.looked)
    for (const side of looked) if (!SIDES[side]) throw new Error(`--looked: no perspective "${side}"`)
    const commit = git(['rev-parse', 'HEAD']).trim()
    const run = load('autopilot', null)
    const dropped = entries.filter((x) => x?.dropped !== undefined)
    const { added, refused, kept } = locked('opportunities', ROOT, () => {
      const kept = backlog()
      const said = admit(entries.filter((x) => !dropped.includes(x)), { repo: s.repo, known: everything(s), ideas: kept.ideas, c: s.c, from: run ? { run: run.started, ...(run.goal ? { goal: run.goal } : {}) } : { session: true } })
      // What scripts find has no day of its own; from now on the first one is kept, as long as it is found.
      kept.first = Object.fromEntries(s.list.filter((x) => !x.idea).slice(0, 200).map((x) => [x.id, kept.first[x.id] ?? new Date().toISOString()]))
      for (const x of dropped) {
        const because = badDrop(x)
        if (because) { said.refused.push({ title: x.title ?? '(no title)', because: [because] }); continue }
        const id = shortId(`idea\0${x.title}\0`)
        // The owner's answer to the same thing stays what it was.
        if (!kept.decisions[id] && !kept.ideas[id]) kept.decisions[id] = { state: 'dismissed', by: 'look', kind: x.type, title: x.title.slice(0, 100), files: Array.isArray(x.files) ? x.files.filter((f) => typeof f === 'string') : [], why: `${x.dropped}: ${x.why}`.slice(0, 300), at: new Date().toISOString() }
      }
      for (const side of looked) kept.looked[side] = { at: new Date().toISOString(), commit }
      save('opportunities', kept)
      return { ...said, kept }
    })
    for (const x of added) log('opportunities', { id: x.id, kind: x.type, state: 'proposed' })
    const now = rank(fromIdeas(Object.fromEntries(added.map((x) => [x.id, x]))), { q: s.q, decisions: kept.decisions, known: s.known, c: s.c })
    return { text: [...now.map((x) => `added    ${row(x)}`), ...(dropped.length ? [`dropped  ${dropped.filter((x) => !badDrop(x)).length} remembered, so that nobody brings them again`] : []), ...refused.map((r) => `refused  ${r.title}\n${r.because.map((b) => `  - ${b}`).join('\n')}`)].join('\n') || 'nothing proposed; the sides count as looked at', code: refused.length ? 1 : 0 }
  }
  if (command === 'export') { const { ideas, decisions } = backlog(); return JSON.stringify({ version: 1, ideas, decisions }, null, 1) }
  if (command === 'import') {
    const text = readFileSync(!id || id === '-' ? 0 : id, 'utf8')
    const came = locked('opportunities', ROOT, () => { const kept = backlog(); const n = carry(text, kept); save('opportunities', kept); return n })
    return `came in: ${came.ideas} ideas, ${came.answers} answers`
  }
  if (command === 'brief') return o.json ? JSON.stringify(specification(one(), s), null, 1) : brief(one(), s)
  if (command === 'prompt') return prompt(one(), s)
  if (command === 'next') {
    if (o['max-risk'] && !Object.hasOwn(RISK, o['max-risk'])) throw new Error('--max-risk: low, medium or high')
    if (o.count !== undefined && !/^[1-9]\d?$/.test(o.count)) throw new Error('--count: 1 to 99')
    const picked = choose(s.list, { count: Number(o.count ?? 1), maxRisk: o['max-risk'] })
    if (o.json) return JSON.stringify(picked.map((x) => ({ ...specification(x, s), prompt: prompt(x, s) })), null, 1)
    return picked.map((x) => prompt(x, s)).join('\n\n---\n\n') || 'nothing is worth it now'
  }
  if (command === 'backlog') return [
    ...s.list.map(row), ...s.outdated.map((x) => `${x.id}    -  NO LONGER TRUE  ${x.title}: ${x.outdated[0]}`),
    ...Object.entries(s.decisions).filter(([, d]) => ['dismissed', 'done'].includes(d.state)).map(([key, d]) => `${key}    -  ${d.state} ${d.at?.slice(0, 10) ?? ''}  ${d.title ?? d.kind}${d.why ? ` - ${d.why}` : ''}`),
  ].join('\n') || 'empty'
  if (command) throw new Error('commands: (none), look, propose, next, brief, prompt, accept, done, dismiss, defer, prefer, worth, backlog, export, import')
  if (o.json) return JSON.stringify(s.list, null, 1)
  const shown = o.all ? s.list : top(s.list)
  const answered = Object.values(s.decisions).filter((d) => !['run', 'look'].includes(d.by) && !['blocked', 'deferred'].includes(d.state))
  return [
    ...shown.map(row),
    s.list.length > shown.length ? `... ${s.list.length - shown.length} more with --all` : '',
    s.outdated.length ? `${s.outdated.length} no longer true: backlog` : '',
    (() => { const n = unanswered(s).filter((x) => x.due).length; return n ? `${n} finished improvement(s): nobody has said whether they were worth it: worth` : '' })(),
    answered.length ? `answers so far: ${answered.filter((d) => d.state !== 'dismissed').length} of ${answered.length} accepted` : '',
  ].filter(Boolean).join('\n') || 'nothing stands out'
})
