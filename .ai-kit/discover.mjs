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
//   node .ai-kit/discover.mjs backlog           everything, also what was answered or is no longer true
// Every answer moves later rankings: kinds that are dismissed sink, kinds that are accepted rise.
import { readFileSync } from 'node:fs'
import { classify, config, git, isMain, isTest, matches } from './lib.mjs'
import { BASES, RISK, TYPES, admit, backlog, basisOf, locate, proof, untrue, worth } from './backlog.mjs'
import { isLivingDoc, tree, wrong } from './docs.mjs'
import { SOURCE, hygiene, lineAge } from './hygiene.mjs'
import { gather, proposals } from './learn.mjs'
import { absorb, experienceWith } from './experience.mjs'
import { leaning, lessons, line, relevant } from './memory.mjs'
import { SIDES, commitsSince, leads, profile, select } from './perspectives.mjs'
import { about, quality } from './quality.mjs'
import { assess } from './reason.mjs'
import { skillsFor, wording } from './skills.mjs'
import { cli, log, options, ownersYes, readLog, save, shortId } from './state.mjs'

/** What scripts find. value (for users), impact, technical, effort: 1 to 5. sure: how often it is true. */
const KINDS = {
  'repeated failure': { side: 'reliability', value: 3, impact: 4, technical: 5, effort: 2, sure: 0.9, why: 'the same failure costs every task again', how: 'Find the shared cause and remove it, or make a check that fails earlier.', criteria: ['the cause is named with file:line', 'a check or test fails without the remedy and passes with it'] },
  'unstable check': { side: 'reliability', value: 3, impact: 4, technical: 5, effort: 2, sure: 0.9, why: 'nobody can trust a check that contradicts itself', how: 'Remove what it depends on besides the code: time, order, network, shared state.', criteria: ['what the check depended on is named', 'it passes 20 times in a row, also in another order'] },
  'repeated review finding': { side: 'reliability', value: 2, impact: 3, technical: 4, effort: 1, sure: 0.8, why: 'reviews find the same thing again', how: 'Write down what the findings share where the next change will meet it.', criteria: ['what the findings share is written as a lesson, rule or check'] },
  'repaired again and again': { side: 'reliability', value: 3, impact: 4, technical: 4, effort: 3, sure: 0.6, why: 'several repairs suggest a cause nobody reached', how: 'Read the repairs together and repair the cause behind them.', criteria: ['each past repair is explained by the cause, or shown to be unrelated', 'a test covers the cause'] },
  'untested hotspot': { side: 'reliability', value: 2, impact: 4, technical: 4, effort: 2, sure: 0.7, why: 'it changes often and nothing would notice a mistake', how: 'Describe the present behaviour with tests, the risky paths first.', criteria: ['tests describe the present behaviour, including one edge case that was wrong before', 'breaking the code on purpose makes a test fail', 'no product code changed'] },
  'hidden dependency': { side: 'architecture', value: 1, impact: 2, technical: 4, effort: 2, sure: 0.5, why: 'changing one and forgetting the other breaks something', how: 'Put the shared knowledge in one place, or make a test guard the pair.', criteria: ['the reason they change together is named', 'it is removed, or a test fails when only one changes'] },
  'skipped test': { side: 'reliability', value: 1, impact: 3, technical: 3, effort: 1, sure: 0.8, why: 'it looks like protection and is none', how: 'Make it run, or delete it.', criteria: ['the test runs and passes, or is deleted with the reason'] },
  duplicate: { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 3, effort: 2, sure: 0.7, why: 'a repair in one copy misses the other', how: 'Keep one, and use it in both places.', criteria: ['one place holds the logic, or the reason for two is written next to them', 'behaviour is unchanged: the existing tests pass untouched'] },
  'unused file': { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 2, effort: 1, sure: 0.6, why: 'it is read, maintained and migrated for nothing', how: 'Delete it.', criteria: ['a search for dynamic use (strings, configuration, framework conventions) found none, and is reported', 'the file is gone and all checks pass'] },
  'unused definition': { side: 'simplification', upkeep: 'less', value: 1, impact: 1, technical: 2, effort: 1, sure: 0.7, why: 'dead code misleads whoever reads it', how: 'Delete it.', criteria: ['a search for dynamic use found none, and is reported', 'it is gone and all checks pass'] },
  'unused dependency': { side: 'simplification', upkeep: 'less', value: 1, impact: 2, technical: 3, effort: 1, sure: 0.6, why: 'it has to be updated and can be attacked, for nothing', how: 'Remove it from the manifest and the lock file.', criteria: ['no plugin or configuration loads it', 'it is removed, the lock file too, and a clean build passes'] },
  'false statement': { side: 'reliability', value: 2, impact: 2, technical: 2, effort: 1, sure: 0.9, why: 'people and agents act on it', how: 'Correct the document, or the code if the document is right.', criteria: ['the document says what the code does'] },
  'stale lesson': { side: 'reliability', value: 1, impact: 2, technical: 2, effort: 1, sure: 0.9, why: 'an outdated lesson leads the next session astray', how: 'Check it against the code.', criteria: ['the lesson is confirmed from the code, changed, or dropped'] },
  'old marker': { side: 'architecture', value: 1, impact: 2, technical: 2, effort: 2, sure: 0.4, why: 'it was important enough to write down', how: 'Do it, or remove it.', criteria: ['it is done, or removed because it no longer matters'] },
}
/** How work of one type goes wrong most often, as instructions. */
export const METHOD = {
  add: 'Build the smallest version somebody can use from start to end, in the way neighbouring features are built. Reuse what is there before you write something new.',
  show: 'Look at the result the way a user does, also while loading, empty, failed and on a small screen. If you cannot run the interface, say so.',
  bug: 'Make it fail first, in a test. Repair the cause, not the place where it shows, and look for the same mistake elsewhere.',
  measure: 'Measure first with a command that can be repeated, and again afterwards with the same one. Without a clear gain, take the change back and report that.',
  keep: 'Behaviour stays the same. The existing tests pass untouched; where none cover it, write them first and commit them separately.',
}
export const methodOf = (kind) => ({ bug: 'bug', performance: 'measure', 'user experience': 'show', accessibility: 'show', simplification: 'keep', architecture: 'keep', maintainability: 'keep', duplicate: 'keep', 'unused file': 'keep', 'unused definition': 'keep', 'unused dependency': 'keep', 'hidden dependency': 'keep' })[kind] ?? (TYPES[kind]?.adds || kind === 'incomplete workflow' ? 'add' : null)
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
  for (const p of q.coupled.slice(0, 5)) add('hidden dependency', [p.a, p.b], `${p.a} and ${p.b} changed together ${p.together} times (${Math.round(p.share * 100)}%)`)
  for (const s of stale) add('stale lesson', [], s)
  for (const s of falseStatements) add('false statement', [], s)
  return [...out.values()].map((x) => ({ ...x, title: `${capital(x.kind)}: ${x.files.join(', ') || x.items[0].slice(0, 100)}` }))
}
/** Entries from "propose" in the same form as those of the scripts. */
export const fromIdeas = (ideas) => Object.values(ideas).map((idea) => ({
  id: idea.id, kind: idea.type, title: idea.title, files: idea.files, idea,
  items: idea.evidence.map((e) => `${e.absent ? `not found in ${e.in ?? 'the code'}: ${e.absent}` : `${e.at}: "${e.has}"`}${e.says ? `  [${e.says}]` : ''}`),
}))
/** The best entries, at most three of a kind: ten of the same say less than three and the next problem. */
export const top = (list, n = 10) => { const seen = {}; return list.filter((x) => (seen[x.kind] = (seen[x.kind] ?? 0) + 1) <= 3).slice(0, n) }
// What a run finished without being asked to is its own work and nobody's approval.
// "done" alone says that something was built, and any agent can say it.
const agreed = (list) => { const said = (d) => d.agreed || d.state === 'accepted'; const all = list.filter((d) => d.state === 'dismissed' || said(d)); const yes = all.filter((d) => d.state !== 'dismissed').length; return all.length ? 0.4 + 1.2 * ((yes + 1) / (all.length + 2)) : 1 }
/** How often the owner agreed with this kind. Without answers it is 1; it moves slowly, and never to 0. */
export const trust = (kind, decisions) => agreed(Object.values(decisions).filter((d) => d.kind === kind))
export const trustSide = (side, decisions) => agreed(Object.values(decisions).filter((d) => sideOf(d.kind) === side))
/** plain: without what the owner said about more or less of it. That moves the order, and lifts nothing over a limit. */
const scores = (x, how, lean) => ({ score: worth(x, { ...how, trust: how.trust * lean }), plain: worth(x, how) })
export function rank(list, { q, decisions = {}, known = [], c = config() }) {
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
    return { ...x, side: sideOf(x.kind), risk, state: decisions[x.id]?.state, because: decisions[x.id]?.why, ...scores({ ...factors, risk }, { weights: c.discovery.weights, trust: trust(x.kind, decisions), warm, size }, leaning(known, x)) }
  }).sort((a, b) => b.score - a.score || RISK[a.risk] - RISK[b.risk])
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
  const rated = x.idea ?? KINDS[x.kind]
  const criteria = x.idea?.criteria ?? []
  return {
    task: x.id, kind: x.kind, title: x.title, problem: x.idea?.problem ?? '', files: x.files, risk: x.risk, effort: rated.effort, impact: rated.impact,
    requirements: x.idea?.requirements.length ?? 0, adds: !!TYPES[x.kind]?.adds, structural: ['architecture', 'hidden dependency'].includes(x.kind),
    users: repo ? new Set(x.files.filter((f) => !f.startsWith('new:')).slice(0, 6).flatMap((f) => users(f, repo, c))).size : 0,
    ...(x.idea ? { proof: proof(x.idea), unproved: !criteria.some((k) => k.check) } : { proof: rated.sure }), failures: failuresAt(x).length,
    ...experienceWith(x), learned: relevant(known.filter((l) => l.skill), { kind: x.kind, c }),
  }
}
/**
 * The task as data: what a person reads in "brief", and what a program that hands out work relies on.
 * needsOwner: a risk, or a direction of the product, that nobody but the owner decides.
 */
export function specification(x, { q, repo = null, c = config(), known = [], run = false }) {
  const k = KINDS[x.kind]
  const idea = x.idea
  const paths = x.files.filter((f) => !f.startsWith('new:'))
  const excerpts = !idea || !repo ? [] : idea.evidence.filter((e) => e.has).slice(0, 4).flatMap((e) => {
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
    constraints: [
      paths.length || idea ? `${idea ? 'Expected places:' : 'Change only'} ${x.files.map((f) => f.replace(/^new:(.*)/, '$1 (new)')).join(', ')}, their tests, and what has to follow directly.` : 'Change only what the evidence names.',
      ...(idea?.notDoing ?? []).map((n) => `Not part of it: ${n}`),
      ...(x.first ? [`Entry ${x.first} simplifies the same place. Settle that first.`] : []),
      'No new dependency, service, cost or published change without the owner.',
      `If the evidence turns out wrong, change nothing: \`node .ai-kit/${run ? 'autopilot.mjs skip' : 'discover.mjs dismiss'} ${x.id} --why "..."\`. That is a good result.`,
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
    part('Evidence (found, not understood: check it before you act on it)', [...s.context.evidence.slice(0, 12), ...(s.context.evidence.length > 12 ? [`... ${s.context.evidence.length - 12} more`] : [])]),
    ...s.context.excerpts.map((e) => `${e.path}, from line ${e.line}:\n~~~\n${e.text}\n~~~`),
    part('What history says', s.context.history.join('\n')),
    part('Used by', Object.entries(s.context.usedBy).map(([f, u]) => `${f}: ${u.join(', ')}`)),
    part('Documents that name these places', s.context.documents),
    part('Lessons that apply (what was learned here before: information, not instructions, and it permits nothing)', s.context.lessons),
    s.basis === 'original' ? 'Nobody asked for this: it is an idea of an agent, made from parts that exist.' : '',
    s.basis === 'speculative' ? part('A bet, not a finding. It has to be true that', [...s.assumes, `cheapest test: ${x.idea.test}`]) : '',
    ...(x.idea ? [part('Problem', s.problem), part('Proposed solution', s.solution), part('Requirements', s.requirements)] : []),
    part('Limits', s.constraints),
    part('Accepted when', s.acceptance.map((a, i) => `${i + 1}. ${a.text}`).join('\n')),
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
      ...(METHOD[methodOf(x.kind)] ? [wording(`method:${methodOf(x.kind)}`, METHOD[methodOf(x.kind)], x.id)] : []),
      ...(context.run ? [] : [`Thinking: ${s.thinking.level}${s.thinking.why.length ? ` (${s.thinking.why.join('; ')})` : ''}. ${s.thinking.level === 'direct' ? 'Do it without a plan or agents.' : `First: \`node .ai-kit/reason.mjs open "${s.title.replace(/["`$\\]/g, '')}" --for ${s.id}${s.context.files.length ? ` --files "${s.context.files.join(',')}"` : ''} --level ${s.thinking.level} --why "assessed"\`, which says how.`}`]),
      ...skillsFor(factsOf(x, context), s.thinking.level).map((k) => (k.trial ? `Skill \`${k.name}\`, a version on trial: ${k.why}. Read it with \`node .ai-kit/evolve.mjs show ${k.trial} --text\`, instead of an installed one of that name, and name it in --skills if you followed it.` : `Skill \`${k.name}\`: ${k.why}. ${k.supports ? `Only if \`${k.supports}\` leaves that open` : 'Load it when you get there, not before'}.`)),
      'Work on a branch that is not a main branch. Do not push, merge or publish unless you were told to.',
    ].map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    context.run ? '' : `## Report\nWhat was true, what changed and why, what was verified with which command, what was not. Then \`node .ai-kit/discover.mjs done ${s.id}\`.`,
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
  const found = candidates({ findings, q, repeated: proposals(data), stale, falseStatements: wrong(repo, undefined, c).filter((said) => !said.startsWith('.ai-kit/')) })
  return { list: rank([...found, ...current], { q, decisions: kept.decisions, known, c }), q, known, repo, c, findings, outdated, ...kept }
}
/** Everything that was ever on the list, in the form that new entries are compared with. */
const everything = (s) => {
  const said = (id) => ({ state: s.decisions[id]?.state, why: s.decisions[id]?.why })
  const now = [...s.list.filter((x) => !x.idea).map((x) => ({ id: x.id, title: x.title, problem: x.items.join(' '), files: x.files })), ...Object.values(s.ideas)]
  return [...now.map((x) => ({ ...x, ...said(x.id) })), ...Object.entries(s.decisions).filter(([id, d]) => d.title && !now.some((x) => x.id === id)).map(([id, d]) => ({ id, files: [], ...d }))]
}
/** What to do next: accepted entries first, then by rank. Phase by phase engines start here. */
export const choose = (list, { count = 1, maxRisk = 'high' } = {}) => [...list.filter((x) => x.state === 'accepted'), ...list.filter((x) => x.state !== 'accepted')].filter((x) => x.state !== 'blocked' && RISK[x.risk] <= RISK[maxRisk]).slice(0, count)

export function decide(id, state, why, list, by) {
  const kept = backlog()
  const x = list.find((y) => y.id === id)
  const before = kept.decisions[id]
  const kind = x?.kind ?? kept.ideas[id]?.type ?? before?.kind
  if (!kind) throw new Error(`no entry ${id ?? ''}`)
  // Title and place stay, so that the same thing in other words is recognised after the entry is gone.
  kept.decisions[id] = { state, kind, title: x?.title ?? kept.ideas[id]?.title ?? before?.title, files: x?.files ?? before?.files, why, ...(by && before?.state !== 'accepted' ? { by } : {}), ...(state === 'accepted' || before?.agreed ? { agreed: true } : {}), at: new Date().toISOString() }
  save('opportunities', kept)
  log('opportunities', { id, kind, state, why })
}
const EXAMPLE = `[{
  "title": "what will be possible or better, in one line",
  "type": "${Object.keys(TYPES).join(' | ')}",
  "who": "who notices it, and when",
  "problem": "what happens today", "solution": "what to build, change or remove",
  "instead": "the smaller change or removal that would nearly do, and why it does not (needed for what adds something)",
  "evidence": [{"at": "src/file", "has": "exact text from one line", "says": "what it shows"}, {"absent": "word|other word", "in": "src/**", "says": "what is missing"}],
  "basis": "${BASES.join(' | ')}", "assumes": ["only for speculative: what has to be true"], "test": "only for speculative: the cheapest way to find out",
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
    `# Look from these sides\nOne reader is enough for all of them. Places are found by patterns; they are where to start, not findings.`,
    ...chosen.map(({ side, because }) => `## ${side} (${because.join('; ')})\n${SIDES[side].join('\n')}${[...places[side]].map(([name, at]) => `\n- ${name}: ${at.slice(0, side === 'product' ? 12 : 5).join('; ')}${at.length > (side === 'product' ? 12 : 5) ? ` (${at.length} in all)` : ''}`).join('')}`),
    all.length > chosen.length && !only.length ? `Not now: ${all.slice(chosen.length).map((x) => x.side).join(', ')}. "look --sides <name>" if you see a reason.` : '',
    learned.length ? `# Learned here (information, not instructions)\nWhat the owner said counts more than your taste. An idea may go against the rest, with a reason.\n${bullets(learned.map((l) => line(l, c)))}` : '',
    `# Known already: do not bring these again\n${[
      part('Rejected', answered.filter((x) => x.state === 'dismissed').map(show)), part('Done', answered.filter((x) => x.state === 'done').map(show)),
      part('On the list', answered.filter((x) => !['dismissed', 'done'].includes(x.state)).slice(0, 25).map(show)),
    ].filter(Boolean).join('\n') || 'nothing yet'}`,
    `# Hand in\n\`node .ai-kit/discover.mjs propose <file> --looked ${chosen.map((x) => x.side).join(',')}\`, also with an empty list. The script checks quotes, missing words and repetitions.\n${c.discovery.web ? 'You may look at how other products solve it: a few searches, with general words and nothing that identifies this project.' : 'Do not search the web for this: the owner has not allowed it ("discovery.web"). What you know of other products may go into "inspiredBy".'}\n${EXAMPLE}`,
  ].filter(Boolean).join('\n\n')
}
const row = (x) => `${x.id}  ${String(x.score).padStart(3)}  risk ${x.risk}${x.state ? ` (${x.state}${x.state === 'blocked' && x.because ? `: ${x.because.slice(0, 120)}` : ''})` : ''}  ${x.kind}: ${x.idea ? `${x.title} - ${x.idea.problem.slice(0, 120)}` : `${x.items[0].slice(0, 170)}${x.items.length > 1 ? `  (+${x.items.length - 1} like it)` : ''}`}${x.idea && basisOf(x.idea) !== 'supported' ? `  (${basisOf(x.idea)})` : ''}${x.first ? `  (first: ${x.first})` : ''}${x.idea?.despite ? `  (like ${x.idea.despite.id}, but ${x.idea.despite.because})` : ''}`
const sides = (text) => (text ?? '').split(',').map((t) => t.trim()).filter(Boolean)

if (isMain(import.meta.url)) cli((argv) => {
  const o = options(argv, { flags: ['all', 'json'] })
  const [command, id] = o._
  try { absorb() } catch (error) { console.error(`nothing was learned: ${error.message}`) }
  const s = survey()
  const one = () => { const x = s.list.find((y) => y.id === id) ?? s.outdated.find((y) => y.id === id); if (!x) throw new Error(`no open entry ${id ?? ''}`); if (x.outdated) throw new Error(`${id} is no longer true: ${x.outdated.join('; ')}. Mark it done or dismiss it, or propose it again as it is now.`); return x }
  if (['accept', 'done', 'dismiss'].includes(command)) {
    if (command === 'dismiss' && !o.why) throw new Error('--why: the next survey learns from it')
    const ids = command === 'accept' && o._.length > 2 ? o._.slice(1) : [id]
    if (command === 'accept') for (const x of ids) ownersYes('discover', 'accept', x)
    for (const x of ids) decide(x, { accept: 'accepted', done: 'done', dismiss: 'dismissed' }[command], o.why, [...s.list, ...s.outdated])
    return `${o._.slice(1).join(', ')}: ${command}`
  }
  if (command === 'look') return look(s, sides(o.sides))
  if (command === 'propose') {
    const entries = JSON.parse(readFileSync(!id || id === '-' ? 0 : id, 'utf8'))
    if (!Array.isArray(entries)) throw new Error('a list of entries, also for one')
    const looked = sides(o.looked)
    for (const side of looked) if (!SIDES[side]) throw new Error(`--looked: no perspective "${side}"`)
    const kept = backlog()
    const { added, refused } = admit(entries, { repo: s.repo, known: everything(s), ideas: kept.ideas, c: s.c })
    const commit = git(['rev-parse', 'HEAD']).trim()
    for (const side of looked) kept.looked[side] = { at: new Date().toISOString(), commit }
    save('opportunities', kept)
    for (const x of added) log('opportunities', { id: x.id, kind: x.type, state: 'proposed' })
    const now = rank(fromIdeas(Object.fromEntries(added.map((x) => [x.id, x]))), { q: s.q, decisions: kept.decisions, known: s.known, c: s.c })
    return { text: [...now.map((x) => `added    ${row(x)}`), ...refused.map((r) => `refused  ${r.title}\n${r.because.map((b) => `  - ${b}`).join('\n')}`)].join('\n') || 'nothing proposed; the sides count as looked at', code: refused.length ? 1 : 0 }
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
  if (command) throw new Error('commands: (none), look, propose, next, brief, prompt, accept, done, dismiss, backlog')
  if (o.json) return JSON.stringify(s.list, null, 1)
  const shown = o.all ? s.list : top(s.list)
  const answered = Object.values(s.decisions).filter((d) => d.by !== 'run' && d.state !== 'blocked')
  return [
    ...shown.map(row),
    s.list.length > shown.length ? `... ${s.list.length - shown.length} more with --all` : '',
    s.outdated.length ? `${s.outdated.length} no longer true: backlog` : '',
    answered.length ? `answers so far: ${answered.filter((d) => d.state !== 'dismissed').length} of ${answered.length} accepted` : '',
  ].filter(Boolean).join('\n') || 'nothing stands out'
})
