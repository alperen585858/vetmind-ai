// What the kit learns in this clone: run history, cases, loops, plans, opportunities. It lies inside .git,
// is shared by all worktrees and is never committed. Lessons worth sharing go into the lessons file.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ROOT, git } from './lib.mjs'
import { commandsIn, judgeCommand } from './hooks/guard.mjs'
import { barredCommand } from './limits.mjs'

const KEEP = 2000
export const learningDir = (cwd = ROOT) => resolve(cwd, git(['rev-parse', '--git-common-dir'], { cwd }).trim(), 'ai-kit-learning')
export const shortId = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8)
export const today = () => new Date().toISOString().slice(0, 10)
export const daysSince = (date, now = Date.now()) => Math.floor((now - Date.parse(date)) / 86_400_000)
export const currentBranch = (cwd = ROOT) => git(['branch', '--show-current'], { cwd }).trim() || 'detached'
export const slug = (text) => text.replace(/[^\w-]+/g, '-').slice(0, 80)

export function load(name, fallback = null, cwd = ROOT) {
  const path = join(learningDir(cwd), `${name}.json`)
  if (!existsSync(path)) return fallback
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return fallback }
}
export function save(name, value, cwd = ROOT) {
  const path = join(learningDir(cwd), `${name}.json`)
  mkdirSync(dirname(path), { recursive: true })
  // Written next to it first, so that a stopped process never leaves half a file.
  writeFileSync(`${path}.new`, JSON.stringify(value, null, 1))
  renameSync(`${path}.new`, path)
}
export function readLog(name, cwd = ROOT) {
  const path = join(learningDir(cwd), `${name}.jsonl`)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : [] } catch { return [] } })
}
/** One line per event. Losing one must never stop the work that reports it. */
export function log(name, entry, cwd = ROOT) {
  try {
    const path = join(learningDir(cwd), `${name}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
    const all = readLog(name, cwd)
    if (all.length > KEEP * 1.2) writeFileSync(path, all.slice(-KEEP).map((e) => `${JSON.stringify(e)}\n`).join(''))
  } catch { /* history is a help, not a gate */ }
}

/**
 * Runs a check that an agent wrote down earlier. Nobody is asked at that moment, so a command the guard
 * would refuse or ask about does not run here at all.
 */
export function runCheck(command, { cwd = ROOT, minutes = 10 } = {}) {
  const verdict = judgeCommand(command, { root: cwd, cwd })
  if (verdict) return { ok: false, refused: true, output: `not run: ${verdict.reason}` }
  // No hook sees this command, so what a run may not do is refused here as well.
  const run = load('autopilot', null, cwd)
  const why = run && commandsIn(command).map((words) => barredCommand(words, run.limits)).find(Boolean)
  if (why) return { ok: false, refused: true, output: `not run: ${why}` }
  const r = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: minutes * 60_000, maxBuffer: 64 * 1024 * 1024 })
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` }
}

/**
 * For what only the owner decides. An agent gets here only when the guard has just asked about exactly this; a
 * command written so that the guard cannot read it was not asked about, and ends here. A person in their own
 * terminal is the owner. Keeps out mistakes and shortcuts, not somebody who sets out to break it.
 */
export function ownersYes(script, command, what = '', cwd = ROOT) {
  if (!process.env.CLAUDECODE) return
  const key = [script, command, what].filter(Boolean).join(' ')
  const asked = load('asked', [], cwd)
  if (!asked.includes(key)) throw new Error(`The owner decides this, and nobody asked them. Run "node .ai-kit/${script}.mjs ${command}${what ? ` ${what}` : ''}" as a plain command of its own, with the guard installed, or let them run it in their terminal.`)
  save('asked', asked.filter((k) => k !== key), cwd)
}

/** "--name value" options, repeatable ones as lists, and the remaining words. */
export function options(argv, { many = [], flags = [] } = {}) {
  const out = { _: [], ...Object.fromEntries(many.map((k) => [k, []])) }
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { out._.push(argv[i]); continue }
    const name = argv[i].slice(2)
    if (flags.includes(name)) { out[name] = true; continue }
    const value = argv[++i]
    if (value === undefined) throw new Error(`--${name} needs a value`)
    if (many.includes(name)) out[name].push(value); else out[name] = value
  }
  return out
}
/** Runs a script's main function: prints what it returns; a mistake in the use of it is exit code 2. */
export function cli(main) {
  try {
    const result = main(process.argv.slice(2))
    const { text, code = 0 } = typeof result === 'string' ? { text: result } : result
    if (text) console.log(text)
    process.exitCode = code
  } catch (error) { console.error(error.message); process.exitCode = 2 }
}
