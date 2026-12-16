// What a run may do: the owner's "autonomy" settings, narrowed for one run. Asked by autopilot.mjs when it
// chooses and judges tasks, and by the guard hook before every edit and command of the session that runs.
import { appendFileSync, rmSync, statSync } from 'node:fs'
import { join as path } from 'node:path'
import { classify, config, isGate, isPrivate, matches } from './lib.mjs'
import { learningDir, load, save } from './state.mjs'

export const MODES = ['discovery', 'assisted', 'autonomous']
export const LEVEL = { none: 0, low: 1, medium: 2, high: 3 }
const NUMBERS = ['maxEffort', 'maxTasks', 'maxAttempts', 'maxFailures', 'maxMinutes', 'maxLines', 'maxLooks', 'minScore', 'maxSteps']
const OPTIONS = { tasks: 'maxTasks', minutes: 'maxMinutes', lines: 'maxLines', risk: 'maxRisk' }
const START_OPTIONS = [...Object.keys(OPTIONS), 'mode', 'scope', 'kinds', 'goal']

/** The settings, checked, and made smaller by the options of "start". An option never allows more than the settings. */
export function limitsOf(a, o = {}) {
  if (!MODES.includes(a.mode)) throw new Error(`autonomy.mode is one of ${MODES.join(', ')}`)
  if (!['low', 'medium'].includes(a.maxRisk)) throw new Error('autonomy.maxRisk is low or medium. High risk needs the owner for each entry: accept it and use the mode assisted')
  for (const n of NUMBERS) if (typeof a[n] !== 'number' || !(a[n] >= 0)) throw new Error(`autonomy.${n} is a number`)
  const unknown = Object.keys(o).filter((k) => k !== '_' && !START_OPTIONS.includes(k))
  if (unknown.length || o._?.length) throw new Error(`start knows ${START_OPTIONS.map((k) => `--${k}`).join(', ')}; not ${[...unknown, ...(o._ ?? [])].join(', ')}`)
  const out = structuredClone(a)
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
  : `mode ${l.mode}: at most ${l.maxTasks} tasks, ${l.maxMinutes} minutes, ${l.maxLines} changed lines, ${l.mode === 'assisted' ? 'only entries the owner accepted' : `places of at most ${l.maxRisk} risk (a larger change is kept, and reported as needing a review); kinds: ${l.kinds.join(', ')}`}; places: ${(l.narrow ?? l.scope).join(', ')}${l.protect.length ? `; never: ${l.protect.join(', ')}` : ''}`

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
export function dismiss(cwd) { save('autopilot-session', null, cwd); rmSync(path(learningDir(cwd), 'autopilot-steps'), { force: true }) }
export const sessions = members
/** One byte per command or edit: several may come at once, and none is lost. */
export function step(cwd) { try { appendFileSync(path(learningDir(cwd), 'autopilot-steps'), '.') } catch { /* a count is no gate */ } }
export function stepsOf(cwd) { try { return statSync(path(learningDir(cwd), 'autopilot-steps')).size } catch { return 0 } }
/** Between tasks the brake in autopilot.mjs stops the run. This is for the task that does not come to an end. */
export function overdue(run, { now = Date.now(), steps = stepsOf() } = {}) {
  const minutes = (now - Date.parse(run.started)) / 60_000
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
  if (script >= 0 && /autopilot/i.test(args[script]) && args[script + 1] === 'start') return 'a run does not extend itself'
  if (script >= 0 && /discover/i.test(args[script]) && args[script + 1] === 'accept') return 'the owner accepts entries, not the run'
  if (script >= 0 && /evolve/i.test(args[script]) && ['trial', 'activate', 'rollback'].includes(args[script + 1])) return 'a run writes candidates; the owner decides what is tried and what becomes active'
  const tests = args.findIndex((a) => /(^|\/)experiment\.mjs$/i.test(a))
  if (tests >= 0 && ['plan', 'enter', 'refine', 'decide'].includes(args[tests + 1])) return 'a run starts no experiments: that would be a loop inside a loop. Its report names what is worth one'
  if (l.mode === 'discovery' && ['commit', 'add', 'merge', 'rebase', 'reset', 'restore', 'checkout', 'switch', 'stash', 'revert'].includes(sub)) return 'the mode is discovery, which changes nothing'
  return null
}
