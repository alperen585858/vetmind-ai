// What a run may do: the owner's "autonomy" settings, narrowed for one run. Asked by autopilot.mjs when it
// chooses and judges tasks, and by the guard hook before every edit and command of the session that runs.
import { appendFileSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join as path } from 'node:path'
import { classify, config, globPattern, isGate, isPrivate, isTest, matches } from './lib.mjs'
import { minutesIn, scaled, wish } from './time.mjs'
import { currentBranch, learningDir, load, log, readLog, save, slug } from './state.mjs'

export const MODES = ['discovery', 'assisted', 'autonomous']
export const LEVEL = { none: 0, low: 1, medium: 2, high: 3 }
const NUMBERS = ['maxEffort', 'maxTasks', 'maxAttempts', 'maxFailures', 'maxMinutes', 'maxLines', 'maxLooks', 'minScore', 'maxSteps', 'maxSessionMinutes']
const OPTIONS = { tasks: 'maxTasks', minutes: 'maxMinutes', lines: 'maxLines', risk: 'maxRisk' }
const START_OPTIONS = [...Object.keys(OPTIONS), 'mode', 'scope', 'kinds', 'goal', 'say', 'for', 'awake', 'only']
/** Options of "start" that stand alone. The guard reads the same line and has to understand it the same way. */
export const START_FLAGS = ['awake']

/**
 * The settings, checked, and made smaller by the options of "start". An option never allows more than the settings.
 * --for and --say name a duration: then the time may go up to maxSessionMinutes, and tasks, lines and commands grow with it.
 */
export function limitsOf(a, o = {}) {
  if (!MODES.includes(a.mode)) throw new Error(`autonomy.mode is one of ${MODES.join(', ')}`)
  if (!['low', 'medium'].includes(a.maxRisk)) throw new Error('autonomy.maxRisk is low or medium. High risk needs the owner for each entry: accept it and use the mode assisted')
  for (const n of NUMBERS) if (typeof a[n] !== 'number' || !(a[n] >= 0)) throw new Error(`autonomy.${n} is a number`)
  const unknown = Object.keys(o).filter((k) => k !== '_' && !START_OPTIONS.includes(k))
  if (unknown.length || o._?.length) throw new Error(`start knows ${START_OPTIONS.map((k) => `--${k}`).join(', ')}; not ${[...unknown, ...(o._ ?? [])].join(', ')}`)
  const said = o.say === undefined ? null : wish(o.say, o.for)
  const duration = o.for === undefined ? said?.minutes ?? null : /^\d+$/.test(o.for) ? Number(o.for) : minutesIn(o.for)
  if (o.for !== undefined && !duration) throw new Error('--for: a duration such as 5h or 90 minutes')
  if (duration !== null && !(duration >= 5)) throw new Error('at least 5 minutes: less is no run')
  if (duration > a.maxSessionMinutes) throw new Error(`${duration} minutes; the owner allows runs of at most ${a.maxSessionMinutes} ("autonomy.maxSessionMinutes" in .ai-kit/config.json)`)
  a = { ...a, ...(duration ? scaled(a, duration) : {}) }
  const out = { ...structuredClone(a), timed: !!duration, focus: said?.focus ?? wish(o.goal ?? '').focus, awake: !!o.awake }
  const list = (text) => text.split(',').map((t) => t.trim()).filter(Boolean)
  for (const [name, setting] of Object.entries(OPTIONS)) {
    if (o[name] === undefined) continue
    if (name === 'risk') {
      if (!['low', 'medium'].includes(o.risk)) throw new Error('--risk is low or medium')
      if (LEVEL[o.risk] < LEVEL[a.maxRisk]) out.maxRisk = o.risk
    } else {
      if (!/^[1-9]\d*$/.test(o[name])) throw new Error(`--${name} is a whole number above 0`)
      out[setting] = Math.min(a[setting], Number(o[name]))
    }
  }
  if (o.only !== undefined) {
    out.only = o.only.split(/[\s,]+/).filter(Boolean)
    if (!out.only.length || out.only.some((id) => !/^[0-9a-f]{8}$/.test(id))) throw new Error('--only: the ids of entries, such as 1a2b3c4d,5e6f7a8b')
  }
  if (o.mode !== undefined) {
    if (!MODES.includes(o.mode)) throw new Error(`--mode is one of ${MODES.join(', ')}`)
    if (MODES.indexOf(o.mode) > MODES.indexOf(a.mode)) throw new Error(`the owner allows the mode "${a.mode}". More is set by them in .ai-kit/config.json: "autonomy": {"mode": "${o.mode}"}`)
    out.mode = o.mode
  }
  if (o.kinds !== undefined) {
    const extra = list(o.kinds).filter((k) => !a.kinds.includes(k) && !a.kinds.includes('*'))
    if (extra.length) throw new Error(`not in autonomy.kinds: ${extra.join(', ')}`)
    out.kinds = list(o.kinds)
  }
  // Both lists hold: a folder named for this run opens nothing that the settings keep closed.
  out.narrow = o.scope === undefined ? null : list(o.scope)
  return out
}
export const describe = (l) => l.mode === 'discovery' ? 'mode discovery: finds and writes tasks, changes no file of the project'
  : `mode ${l.mode}: at most ${l.maxTasks} tasks, ${l.maxMinutes} minutes, ${l.maxLines} changed lines, ${l.only ? `only these entries: ${l.only.join(', ')}` : l.mode === 'assisted' ? 'only entries the owner accepted' : `places of at most ${l.maxRisk} risk (a larger change is kept, and reported as needing a review); kinds: ${l.kinds.join(', ')}`}; places: ${(l.narrow ?? l.scope).join(', ')}${l.protect.length ? `; never: ${l.protect.join(', ')}` : ''}${l.timed ? `. That is ${Math.round(l.maxMinutes / 6) / 10} hours without anybody watching; what is kept waits on the branch for your review` : ''}${l.awake ? '. Keeps the computer awake for that long' : ''}`

/** Why a run must not change this file, or null. */
export function barred(file, l, c = config()) {
  if (l.mode === 'discovery') return 'the mode is discovery, which changes nothing'
  if (isPrivate(file, c)) return 'it can hold secrets or private data'
  if (isGate(file, c)) return 'it decides what "passed" means or what the agent may do'
  if (matches(file, l.protect)) return 'the owner protects it'
  // Notes and lessons belong to every task.
  if ([c.progressFile, c.memory.file].includes(file)) return null
  if (!matches(file, l.scope) || (l.narrow && !matches(file, l.narrow))) return 'it is outside the scope of this run'
  const { level } = classify([{ path: file, status: 'M' }], 0, c)
  if (l.mode === 'autonomous' && LEVEL[level] > LEVEL[l.maxRisk]) return `it is ${level} risk`
  return null
}

/** Commands of autopilot.mjs that make a session part of the run: from then on the limits apply to it. */
export const RUN_COMMANDS = ['start', 'next', 'done', 'skip', 'block']
const members = (cwd) => load('autopilot-session', null, cwd)?.ids ?? []
export function join(id, transcript, cwd) {
  if (!id || members(cwd).some((m) => m.id === id)) return
  save('autopilot-session', { ids: [...members(cwd), { id, transcript: transcript ?? null }] }, cwd)
}
/** Nobody belongs to a run any more: it has ended. */
export function dismiss(cwd) { save('autopilot-session', null, cwd); forgetAgents(cwd); for (const f of ['autopilot-steps', 'autopilot-gaps']) rmSync(path(learningDir(cwd), f), { force: true }) }
export const sessions = members
/** Longer than this without a command or edit, and nobody works: the app was closed, or the computer slept. */
const QUIET = 15 * 60_000
const lastStep = (cwd) => { try { return Math.round(statSync(path(learningDir(cwd), 'autopilot-steps')).mtimeMs) } catch { return null } }
/** One byte per command or edit: several may come at once, and none is lost. A long silence before it is written down. */
export function step(cwd, now = Date.now()) {
  try {
    const last = lastStep(cwd)
    if (last !== null && now - last > QUIET) appendFileSync(path(learningDir(cwd), 'autopilot-gaps'), `${last} ${now}\n`)
    appendFileSync(path(learningDir(cwd), 'autopilot-steps'), '.')
  } catch { /* a count is no gate */ }
}
/** A long command has ended: the time it took was work and no silence. */
export function worked(from, cwd) {
  try {
    // What was silent before the command began stays silent.
    const last = lastStep(cwd)
    if (last === null) return
    if (from - last > QUIET) appendFileSync(path(learningDir(cwd), 'autopilot-gaps'), `${last} ${from}\n`)
    const now = new Date(); utimesSync(path(learningDir(cwd), 'autopilot-steps'), now, now) } catch { /* no run */ }
}
/**
 * Minutes since the start, and those of them in which somebody worked: without the owner's pauses and without long
 * silences. The budget is work, so a night with the computer closed does not use it up. last: minutes since the last step.
 */
export function clock(run, { now = Date.now(), cwd } = {}) {
  const from = Date.parse(run.started)
  let gaps = []
  try { gaps = readFileSync(path(learningDir(cwd), 'autopilot-gaps'), 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ').map(Number)) } catch { /* none */ }
  const last = lastStep(cwd)
  // Records of an older run say nothing about this one.
  if (last !== null && last >= from && now - last > QUIET) gaps.push([last, now])
  const away = [...gaps.map(([a, b]) => [a + QUIET, b]), ...(run.pauses ?? []).map((p) => [Date.parse(p.from), p.to ? Date.parse(p.to) : now])]
    .map(([a, b]) => [Math.max(a, from), Math.min(b, now)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])
  let lost = 0
  let end = from
  for (const [a, b] of away) { lost += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b) }
  const wall = (now - from) / 60_000
  return { wall: Math.round(wall), active: Math.round(wall - lost / 60_000), last: last !== null && last >= from ? Math.round((now - last) / 60_000) : null }
}
/** A yes for some hours is no yes for next week. */
export const lapsed = (run, now = Date.now()) => now - Date.parse(run.started) > Math.max(24 * 60, run.limits.maxMinutes * 2) * 60_000
export const paused = (run) => !!run?.pauses?.length && !run.pauses.at(-1).to
export function stepsOf(cwd) { try { return statSync(path(learningDir(cwd), 'autopilot-steps')).size } catch { return 0 } }
/** Between tasks the brake in autopilot.mjs stops the run. This is for the task that does not come to an end. */
export function overdue(run, { now = Date.now(), steps = stepsOf() } = {}) {
  const minutes = clock(run, { now }).active
  if (lapsed(run, now)) return 'The yes for this run is too old: it was given for one sitting'
  if (minutes > run.limits.maxMinutes + Math.max(10, run.limits.maxMinutes * 0.2)) return `The ${run.limits.maxMinutes} minutes of this run are over`
  if (steps > run.limits.maxSteps * 1.2) return `This run has used ${steps} commands and edits of ${run.limits.maxSteps}`
  return null
}

/** The run this session works on, or null. On another branch or in another worktree it is still that run. */
export function runOf(session, cwd) {
  const run = load('autopilot', null, cwd)
  return run && session && members(cwd).some((m) => m.id === session) ? run : null
}
/** Index of the git subcommand, after global options such as -C dir and -c key=value. */
export function subcommandAt(args) {
  let i = 0
  while (args[i]?.startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)$/.test(args[i]) ? 2 : 1
  return i
}
/** gh words without its options, which may stand anywhere: gh -R owner/repo pr merge 5. */
export function ghWords(args) {
  const words = []
  for (let i = 0; i < args.length; i++) {
    if (/^(-R|--repo|--hostname)$/.test(args[i])) i++
    else if (!args[i].startsWith('-')) words.push(args[i])
  }
  return words
}
const READS_GH = /^(view|list|status|diff|checks|watch)$/
const ADDS = /^(install|i|add|uninstall|un|unlink|link|remove|rm|r|update|up|upgrade|publish|dedupe|audit|get|push|sync|lock|require)$/
const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'pipx', 'uv', 'poetry', 'cargo', 'go', 'gem', 'bundle', 'composer', 'brew']
/** "npm install" alone installs what the lock file says; every other form changes packages. */
function changesPackages(name, words) {
  if (/^python[\d.]*$/.test(name)) return false
  if (!MANAGERS.includes(name) || /^(run|test|t|exec|start|ci|ls|list|show|why|view|build|check|vet|fmt|x|tree|config)$/.test(words[0] ?? '')) return false
  if (['pkg', 'mod'].includes(words[0])) return !/^(get|graph|why|verify|download)$/.test(words[1] ?? 'get')
  const at = words.slice(0, 3).findIndex((w) => ADDS.test(w))
  return at >= 0 && (words.length > at + 1 || !/^(install|i|sync|audit|link)$/.test(words[at]))
}
/** Why a run must not start this command (given as words), or null. */
export function barredCommand([command, ...args], l) {
  const name = command.split('/').pop()
  const words = args.filter((a) => !a.startsWith('-'))
  const sub = name === 'git' ? args[subcommandAt(args)] : null
  if (sub === 'push') return 'a run never pushes'
  if (sub === 'switch' || (sub === 'checkout' && !args.includes('--')) || (sub === 'worktree' && !words.includes('list'))) return 'a run stays on its branch and in its checkout (one file back: git restore <file>)'
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name) && ['exec', 'x', 'dlx'].includes(words[0])) { const rest = args.slice(args.indexOf(words[0]) + 1).filter((a, i) => i || a !== '--'); return rest.length ? barredCommand(rest, l) : null }
  const [group, action] = ghWords(args)
  if (name === 'gh' && group && !['status', 'search'].includes(group) && !READS_GH.test(action ?? '')) return 'a run changes nothing on GitHub'
  if (args[0] === '-m' && /^pip/.test(args[1] ?? '') && /^python/.test(name)) return barredCommand(args.slice(1), l)
  if (changesPackages(name, words)) return 'a run neither changes dependencies nor publishes'
  const script = args.findIndex((a) => /(^|\/)(autopilot|discover|evolve)\.mjs$/i.test(a))
  if (script >= 0 && /autopilot/i.test(args[script]) && ['start', 'resume'].includes(args[script + 1])) return 'a run neither extends itself nor ends the pause of its owner'
  if (script >= 0 && /discover/i.test(args[script]) && ['accept', 'import'].includes(args.slice(script + 1).find((a) => !a.startsWith('-')))) return 'the owner accepts entries and brings answers in, not the run'
  if (script >= 0 && /evolve/i.test(args[script]) && ['trial', 'activate', 'rollback'].includes(args[script + 1])) return 'a run writes candidates; the owner decides what is tried and what becomes active'
  if (args.some((a, i) => /(^|\/)roadmap\.mjs$/i.test(a) && ['agree', 'extend', 'stop'].includes(args[i + 1]))) return 'the owner gives an objective more budget or less proof, and ends it; not the run'
  if (args.some((a, i) => /(^|\/)exchange\.mjs$/i.test(a) && ['give', 'take', 'back'].includes(args[i + 1]))) return 'what leaves this project or comes in is the owner\'s decision, not the run\'s'
  const tests = args.findIndex((a) => /(^|\/)experiment\.mjs$/i.test(a))
  if (tests >= 0 && ['plan', 'enter', 'refine', 'decide'].includes(args[tests + 1])) return 'a run starts no experiments: that would be a loop inside a loop. Its report names what is worth one'
  if (args.some((a, i) => /(^|\/)research\.mjs$/i.test(a) && ['plan', 'try', 'settle', 'close', 'drop'].includes(args[i + 1]))) return 'a run asks questions about the way of working; it neither measures versions of it nor decides what was learned'
  if (l.mode === 'discovery' && ['commit', 'add', 'merge', 'rebase', 'reset', 'restore', 'checkout', 'switch', 'stash', 'revert'].includes(sub)) return 'the mode is discovery, which changes nothing'
  return null
}

// --- Agents that work for a session. Their steps are in the plan of its branch; team.mjs hands them out.

/** The branch of a handed-out step: whose plan, which step, and a token, so that it never meets a branch of somebody else. */
export const teamBranch = (branch, step, token) => `ai-kit-team/${slug(branch)}/${slug(String(step)).slice(0, 30)}-${token}`
/** {plan, step} of a checkout: step is undefined on the coordinator's branch, null where nothing is out any more. */
function teamAt(root) {
  const branch = currentBranch(root)
  // Where a result is being joined nobody works.
  if (branch.startsWith('ai-kit-join/')) return { plan: null, step: null }
  const of = /^ai-kit-team\/([^/]+)\/[^/]+-[0-9a-f]{8}$/.exec(branch)?.[1]
  const plan = load(`plans/${of ?? slug(branch)}`, null, root)
  return { plan, step: of ? plan?.steps.find((s) => s.work?.state === 'out' && s.work.branch === branch) ?? null : undefined }
}
/** 'team' in the checkout of a step, 'main' where the plan with steps at work is coordinated, or null. */
export function sharing(root) {
  const { plan, step } = teamAt(root)
  return step !== undefined ? 'team' : plan?.steps.some((s) => s.work?.state === 'out') ? 'main' : null
}
const outside = (s, file) => !(s.files ?? []).map((f) => f.replace(/^new:/, '')).some((g) => file === g || file.startsWith(`${g.replace(/\/$/, '')}/`) || globPattern(g).test(file))
const handed = (plan) => plan?.steps.filter((s) => s.work?.state === 'out' && !s.work.reads) ?? []
/** Why this file is not for whoever edits it now, or null. agent: the id of a delegated agent, or nothing. */
export function barredShare(file, root, agent, c = config()) {
  const { plan, step } = teamAt(root)
  if (step === null) return 'this step is not handed out any more. Stop, and say what you have'
  if (step && agent) {
    // The first agent that edits here is the one this checkout was made for.
    const claims = readLog('claims', root)
    const holder = claims.find((x) => x.token === step.work.token)?.agent
    if (holder ? holder !== agent : claims.some((x) => x.agent === agent && handed(plan).some((s) => s.work.token === x.token))) return `this is the checkout of another agent, for step ${step.id}`
  }
  if (step && classify([{ path: file, status: 'M' }], 0, c).level === 'high') return 'it is high risk, which stays with the session that gave you this work'
  if (step) {
    const why = outside(step, file) && (!isTest(file, c) || handed(plan).some((s) => s !== step && !outside(s, file))) ? `it is not part of step ${step.id}. Say so under "blocked" if the step cannot do without it` : null
    // Only an edit that is allowed claims the checkout: a mistake must not take it from its agent.
    if (!why && agent && !readLog('claims', root).some((x) => x.token === step.work.token)) log('claims', { token: step.work.token, agent }, root)
    return why
  }
  const mine = handed(plan)
  if (agent && mine.length) return 'an agent works in the checkout it was given, not here'
  const taken = mine.find((s) => !outside(s, file))
  return taken ? `step ${taken.id} is with an agent. Collect or cancel it first: node .ai-kit/team.mjs next` : null
}
const COORDINATES = /(^|\/)(autopilot|team|plan|discover|evolve|research|experiment|reason|memory|case|loop|flow|evaluate|interface|roadmap|exchange)\.mjs$/i
const LOOKS = /^(self|gaps|lineage|trust|status|show|list|find|check|brief|record|methods|form|measure|identity|compare)$/
/** Why a delegated agent must not run this command (given as words), or null. */
export function barredHelper(words, l) {
  const at = words.findIndex((w) => COORDINATES.test(w))
  const note = words.findIndex((w) => /(^|\/)context\.mjs$/i.test(w))
  if ((at >= 0 && !LOOKS.test(words[at + 1] ?? '')) || (note >= 0 && ['keep', 'forget'].includes(words[note + 1]))) return 'the records have one writer, the session that gave you this work. Put it into your answer'
  return barredCommand(words, l)
}
const countFile = (cwd, what) => path(learningDir(cwd), `team-${what}`)
/** what: agents, or lookups, which are cheap and have three times the room. */
export function agentsUsed(cwd, what = 'agents') { try { return statSync(countFile(cwd, what)).size } catch { return 0 } }
export function forgetAgents(cwd) { for (const what of ['agents', 'lookups']) rmSync(countFile(cwd, what), { force: true }) }
/** The start of the agent that has this step, as the guard saw it, with the model the call really named. */
export const startOf = (token, cwd) => readLog('starts', cwd).findLast((x) => x.token === token) ?? null
/** Agents that read and answer. The auditor is not counted: a check must not fail for want of a budget. */
const READERS = ['advisor', 'Explore', 'Plan', 'claude-code-guide', 'web-fetch']
/**
 * Whether an agent may be started, asked for every start. Without a run and without a plan that hands out work
 * nothing is limited here. Counts what it lets through. @returns the reason against it, or null.
 */
export function barredAgent(call, { agent = null, run = null, root, c = config() }) {
  const { plan, step: here } = teamAt(root)
  const type = call.subagent_type ?? 'general-purpose'
  if (!run && here === undefined && !plan?.team?.agents && !plan?.steps.some((s) => s.work?.state === 'out')) return null
  if (agent) return 'an agent starts no agents. Do it yourself, or say in your answer what is missing'
  if (type === 'auditor') return null
  if (run?.halted) return 'the owner halted this run'
  if (run && overdue(run)) return overdue(run)
  const token = /Handed out: (\w{8})\b/.exec(call.prompt ?? '')?.[1]
  if (!READERS.includes(type) && type !== c.guard.lookupAgent) {
    const step = plan?.steps.find((s) => s.work?.state === 'out' && s.work.token === token)
    if (!step) return 'an agent that can change files gets a step of the plan, with its own checkout: node .ai-kit/team.mjs hand <step>, and its words unchanged as the prompt'
    if (startOf(token, root)) return `step ${step.id} has its agent. Continue that one, or collect or cancel the step`
    if ((call.model ?? null) !== (step.work.model ?? null)) return `step ${step.id} goes to ${step.work.model ? `the model "${step.work.model}"` : 'the model of the session: leave "model" out'}`
  }
  const what = type === c.guard.lookupAgent || type === 'Explore' ? 'lookups' : 'agents'
  const most = c.team.maxCalls * (what === 'lookups' ? 3 : 1)
  const full = `team.maxCalls allows ${most} ${what} for one piece of work. Go on without`
  if (agentsUsed(root, what) >= most) return full
  // Counted, then compared again: of two that start at once, one sees the other.
  try { appendFileSync(countFile(root, what), '.') } catch { /* counted next time */ }
  if (agentsUsed(root, what) > most) return full
  if (token) log('starts', { token, type, model: call.model ?? null }, root)
  return null
}
