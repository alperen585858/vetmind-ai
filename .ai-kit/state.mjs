// What the kit learns in this clone: run history, cases, loops, plans, opportunities. It lies inside .git,
// is shared by all worktrees and is never committed. Lessons worth sharing go into the lessons file.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROOT, commonDir, git } from './lib.mjs'
import { commandsIn, judgeCommand } from './hooks/guard.mjs'
import { barredCommand } from './limits.mjs'

const KEEP = 2000
export const learningDir = (cwd = ROOT) => join(commonDir(cwd), 'ai-kit-learning')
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
const held = new Set()
/**
 * Reading a record, changing it and writing it back, without another command doing the same in between. What takes
 * long, such as a check, runs outside. A lock whose process is gone is removed.
 */
export function locked(name, cwd, work) {
  const file = join(learningDir(cwd), `${name}.lock`)
  if (held.has(file)) return work()
  mkdirSync(dirname(file), { recursive: true })
  for (const until = Date.now() + 20_000; ;) {
    try { writeFileSync(file, String(process.pid), { flag: 'wx' }); break } catch (error) { if (error.code !== 'EEXIST') throw error }
    let gone = false
    let said = ''
    try {
      said = readFileSync(file, 'utf8')
      const pid = Number(said)
      if (pid) try { process.kill(pid, 0) } catch (error) { gone = error.code === 'ESRCH' } else gone = Date.now() - statSync(file).mtimeMs > 10_000
      // The number may belong to another program by now. Nothing here takes this long.
      gone ||= Date.now() - statSync(file).mtimeMs > 30 * 60_000
    } catch { continue }
    if (gone) {
      // Only one of those who wait takes it away, after a second look; the others see the new one.
      const turn = `${file}.turn`
      try { writeFileSync(turn, '', { flag: 'wx' }) } catch { try { if (Date.now() - statSync(turn).mtimeMs > 10_000) rmSync(turn, { force: true }) } catch { /* gone already */ } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); continue }
      try { if (readFileSync(file, 'utf8') === said) rmSync(file, { force: true }) } catch { /* gone already */ }
      rmSync(turn, { force: true })
      continue
    }
    if (Date.now() > until) throw new Error(`another command is changing the same record. Try again when it is done. If none runs: delete ${file}`)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
  held.add(file)
  try { return work() } finally { held.delete(file); rmSync(file, { force: true }) }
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

/** Why a command cannot tell right from wrong, seen from its words alone. */
export function hollow(check) {
  const t = check.trim()
  if (/^(true|:|exit 0|echo\b[^|&;]*|printf\b[^|&;]*)$/.test(t) || /(\|\||;)\s*(true|:|exit 0)\s*$/.test(t)) return 'it always passes'
  if (/^(!\s*)?(test|\[)\s+-[efds]\s|^ls\b[^|&;]*$/.test(t)) return 'it only sees that a file is there'
  if (/^(!\s*)?(git grep|grep|rg)\b[^|&;]*$/.test(t)) return 'it only finds words in a file, not what the code does'
  return null
}
/**
 * Runs a check that an agent wrote down earlier. Nobody is asked at that moment, so a command the guard
 * would refuse or ask about does not run here at all.
 * alone: in a group of its own, which ends with it. For code that may never end: the shell can be stopped, what it
 * started would go on.
 */
export function runCheck(command, { cwd = ROOT, minutes = 10, alone = false } = {}) {
  const verdict = judgeCommand(command, { root: cwd, cwd })
  if (verdict) return { ok: false, refused: true, output: `not run: ${verdict.reason}` }
  // No hook sees this command, so what a run may not do is refused here as well.
  let run = null
  try { run = load('autopilot', null, cwd) } catch { run = load('autopilot') } // a folder outside of any repository
  const why = run && commandsIn(command).map((words) => barredCommand(words, run.limits)).find(Boolean)
  if (why) return { ok: false, refused: true, output: `not run: ${why}` }
  const group = alone && process.platform !== 'win32'
  // Nobody else would end this group when this process is stopped from outside.
  const watched = group ? `{ while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; kill -9 0; } </dev/null >/dev/null 2>&1 &\n${command}` : command
  const r = spawnSync(watched, { cwd, shell: true, encoding: 'utf8', timeout: Math.ceil(minutes * 60_000), maxBuffer: 64 * 1024 * 1024, ...(group ? { detached: true } : {}) })
  if (group && r.pid) try { process.kill(-r.pid, 'SIGKILL') } catch { /* all of it has ended */ }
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

/** Files that decide what somebody sees. */
export const FACE = /\.(tsx|jsx|vue|svelte|html?|css|scss|sass|less|erb|hbs|ejs|twig|astro)$|\.blade\.php$/
/** What interface.mjs saw last of each view. */
export const views = (cwd = ROOT) => load('views', {}, cwd).latest ?? {}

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
export async function cli(main) {
  try {
    const result = await main(process.argv.slice(2))
    const { text, code = 0 } = typeof result === 'string' ? { text: result } : result
    if (text) console.log(text)
    process.exitCode = code
  } catch (error) { console.error(error.message); process.exitCode = 2 }
}
