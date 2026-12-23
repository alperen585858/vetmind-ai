// Shared helpers: configuration, what changed, how risky it is, and the receipts.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const CONFIG_PATH = '.ai-kit/config.json'

/** Everything a project can change. .ai-kit/config.json is laid over this; lists there replace lists here. */
export const DEFAULTS = {
  base: 'origin/main',
  progressFile: 'PROGRESS.md',
  // Files that cannot change how the product behaves. `always` wins over `ignore`.
  code: { ignore: ['**/*.{md,pdf,txt,png,jpg,jpeg,webp,svg}', 'docs/**', 'LICENSE*'], always: ['**/requirements*.txt'] },
  // Added to the usual test names (tests/, *.test.ts, test_x.py, x_test.go ...).
  tests: [],
  risk: { high: ['**/migrations/**', '**/Dockerfile*', '**/docker-compose*'], medium: [], access: [], gate: [], smallChangeLines: 80 },
  audit: { required: true },
  // {name, run, when: [globs], cwd, quick, minRisk: "medium", alone, reuse}
  checks: [],
  // {match: [globs], run: "npx vitest run {files}", cwd}
  changedTests: [],
  // Folders linked into the temporary checkout that proves a regression test fails on the old code.
  proofLinks: ['node_modules'],
  // Real files that nobody looks into during research and that never enter a commit.
  privatePaths: [],
  guard: {
    mainBranches: ['main', 'master'], lookupAgent: 'Explore', requireCi: true,
    migrations: ['**/migrations/**', '**/alembic/versions/**'],
    safeToDelete: ['node_modules', 'dist', 'build', 'coverage', 'test-results', '.pytest_cache', '.ruff_cache', '.mypy_cache'],
    // {pattern: "regular expression on the whole command", reason}
    deny: [], ask: [],
  },
  // settings: {pattern: "\\bAPP_[A-Z_]+\\b", code: [globs], documentedIn: [".env.example"]}
  // impact: {when: [globs], update: [documents], what}
  docs: { records: ['CHANGELOG.md', '.github/**', 'docs/archive/**'], alwaysLoadedLimit: 4500, settings: null, impact: [], changelog: null },
  where: { text: [], locale: 'en' },
  hygiene: { ignore: [], largeFile: 800 },
  // file: lessons shared by commit; everything else stays in this clone. limit, maxChars: what one task is given.
  // max: records kept. never: regular expressions for what is not remembered, such as names of people or cases.
  memory: { file: 'LESSONS.md', days: 180, limit: 5, maxChars: 1600, max: 200, never: ['\\b(patient|diagnosis|medical record|hasta)\\b.{0,40}\\d'] },
  // debt.mjs. read: may it read what a person wrote in the session records of this machine; only numbers are kept.
  // times: how often something is said before it counts as repeated. days: how far back it reads.
  prompting: { read: true, times: 3, days: 60 },
  // goals: what the owner wants, in sentences. web: may discovery look at other products on the internet?
  discovery: { perspectives: 3, always: [], never: [], goals: [], web: false, weights: { value: 0.35, impact: 0.3, technical: 0.2, innovation: 0.15 } },
  // reason.mjs: rounds of criticism for one decision, and how many advisor agents it may suggest (0 to 3).
  // maxSkills, maxSkillChars: skills named for one task, and the room they may take together.
  reasoning: { maxRounds: 2, maxAdvisers: 2, maxSkills: 3, maxSkillChars: 7000 },
  // team.mjs. maxAgents: at the same time, beside the session that coordinates; 0 is always alone. maxCalls: agents
  // started for one plan or run. minGain: share of the time that has to be saved. worth: percent more tokens that one
  // percent less time may cost, by the urgency of the plan; 0 is never for speed. maxTokens: 0 is no limit, and only
  // what is reported counts. models.light: named for small, checked steps; null leaves every agent the session's model.
  team: { maxAgents: 2, maxCalls: 8, maxRetries: 1, maxMinutes: 30, minGain: 0.25, worth: { low: 0, normal: 1, high: 2 }, maxTokens: 0, maxBriefChars: 7000, models: { light: 'haiku' } },
  // experiment.mjs and compare.mjs: weights of single measures (0 to 10), how often a difference may be chance, tasks
  // on both sides before "no difference" is said, and what one experiment may cost.
  experiments: { priorities: {}, maxChance: 0.1, minPairs: 5, maxRuns: 24, maxRounds: 3, maxMinutes: 120 },
  // verify.mjs. parallel: checks at the same time; one with "alone": true always runs by itself. reuseMinutes: how long a
  // passed check counts for content that is identical in every file; 0 never, and never for high risk or "reuse": false.
  verify: { parallel: 1, reuseMinutes: 120 },
  // exchange.mjs: may experience leave for, or come in from, other projects? names: more words that would say whose
  // project this is, such as customers and products.
  exchange: { out: false, in: false, names: [] },
  // roadmap.mjs: what one objective may use before the owner is asked. failures: in a row.
  roadmap: { tasks: 20, days: 30, failures: 3 },
  // context.mjs: characters and files of one reading list, and answers kept for later.
  context: { maxChars: 40000, maxFiles: 8, maxAnswers: 100 },
  // interface.mjs. browser: path of a Chrome, Chromium or Edge; null looks for an installed one. widths in pixels.
  interface: { browser: null, widths: [375, 1280] },
  // evaluate.mjs: deliberate mistakes tried by one probe, and how long it may take.
  evaluation: { maxMistakes: 12, maxMinutes: 3 },
  // evolve.mjs: separate tasks before something is proposed, proposals per run, tasks under trial before a
  // version counts as evaluated, characters of a skill, proposals kept. open: candidates that wait or are tried at the
  // same time. rest: tasks without a new attempt after three in a row brought nothing. allow: what may be tried, kept and
  // taken back without asking, once it is merged: {"context.maxFiles": [4, 14], "memory.limit": [2, 8], "lessons": true}.
  evolution: { minTasks: 3, perRun: 2, minTrials: 3, maxChars: 3000, max: 60, open: 3, rest: 10, allow: {} },
  // What a run of autopilot.mjs may do. mode: discovery (changes nothing), assisted (entries the owner
  // accepted) or autonomous. kinds: types of discover.mjs, "*" for all; the ones that add functions are not
  // in the default. scope and protect are patterns; gates, private files and high risk are closed in any case.
  autonomy: {
    mode: 'discovery', scope: ['**'], protect: [],
    kinds: ['bug', 'incomplete workflow', 'user experience', 'accessibility', 'performance', 'reliability', 'maintainability', 'simplification', 'repeated failure', 'unstable check', 'untested hotspot', 'skipped test', 'duplicate', 'unused file', 'unused definition', 'false statement', 'stale lesson'],
    maxRisk: 'low', maxEffort: 3, maxTasks: 5, maxAttempts: 2, maxFailures: 3, maxMinutes: 90, maxLines: 400, maxLooks: 2, minScore: 8,
    // Commands and edits of the sessions that work on the run, counted by the guard.
    maxSteps: 500,
    // The longest run that may be asked for by its duration ("for 5 hours"). Tasks, lines and commands then grow in
    // proportion to maxMinutes, and the question before the start names them.
    maxSessionMinutes: 360,
  },
}
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
export function merge(defaults, own, path = '') {
  const out = { ...defaults }
  for (const [key, value] of Object.entries(own ?? {})) {
    const name = path ? `${path}.${key}` : key
    if (!(key in defaults)) { if (key.startsWith('$')) continue; throw new Error(`${CONFIG_PATH}: unknown setting "${name}"`) }
    if (defaults[key] !== null && value !== null && (plainObject(defaults[key]) !== plainObject(value) || Array.isArray(defaults[key]) !== Array.isArray(value))) throw new Error(`${CONFIG_PATH}: "${name}" has the wrong type`)
    // An empty one has names that the project chooses.
    out[key] = plainObject(defaults[key]) && Object.keys(defaults[key]).length ? merge(defaults[key], value, name) : value
  }
  return out
}
const loaded = new Map()
export function config(root = ROOT) {
  if (!loaded.has(root)) {
    const path = join(root, CONFIG_PATH)
    let own = {}
    if (existsSync(path)) try { own = JSON.parse(readFileSync(path, 'utf8')) } catch (error) { throw new Error(`${CONFIG_PATH} is not valid JSON: ${error.message}`) }
    loaded.set(root, merge(DEFAULTS, own))
  }
  return loaded.get(root)
}

export function globPattern(glob) {
  const source = glob.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\{([^}]*)\}/g, (_, list) => `(${list.split(',').join('|')})`)
    .replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m])
  return new RegExp(`^${source}$`)
}
const compiled = new Map()
export function matches(path, globs = []) {
  return globs.some((glob) => {
    if (!compiled.has(glob)) compiled.set(glob, globPattern(glob))
    return compiled.get(glob).test(path)
  })
}

/** True when this module is the script being run, also through a symlinked folder. */
export function isMain(url) {
  return !!process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url))
}

export function git(args, { cwd = ROOT, input, allowFail = false, timeout = 20_000 } = {}) {
  try {
    return execFileSync('git', args, { cwd, input, encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    if (allowFail) return ''
    throw new Error(`git ${args.join(' ')}: ${String(error.stderr || error.message).trim()}`)
  }
}
export function mergeBase(base = config().base, head = 'HEAD', cwd = ROOT) {
  if (!git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd, allowFail: true }).trim()) throw new Error(`"${base}" does not exist here. Fetch it, or set "base" in ${CONFIG_PATH} to the branch changes are merged into.`)
  return git(['merge-base', base, head], { cwd }).trim()
}

/** Changing these changes what "passed" means. */
const GATES = ['.github/workflows/**', '.ai-kit/**', '.claude/settings.json', '.claude/{hooks,agents,skills,rules}/**', '.githooks/**', 'CLAUDE.md']
export const isGate = (path, c = config()) => matches(path, GATES) || matches(path, c.risk.gate)
export const isCode = (path, c = config()) => isGate(path, c) || matches(path, c.code.always) || !matches(path, c.code.ignore)
export const isTest = (path, c = config()) => /(^|\/)(tests?|__tests__|e2e|spec)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)
  || /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path) || /_test\.(go|rb|dart)$/.test(path) || /_spec\.rb$/.test(path) || /Tests?\.(java|kt|cs|swift)$/.test(path) || matches(path, c.tests)
export const isPrivate = (path, c = config()) => /(^|\/)\.env(?!rc$|\.(example|sample|template)$)[^/]*$/i.test(path) || /\.(sqlite3?|pem|key|p12|pfx)$/i.test(path) || matches(path, c.privatePaths)
export const DEPENDENCIES = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|poetry\.lock|uv\.lock|go\.sum|Cargo\.lock|Gemfile\.lock)$/
/** Files in which somebody writes which packages are used. They can hold other settings too. */
export const MANIFESTS = /(^|\/)(pyproject\.toml|Pipfile|Cargo\.toml|go\.mod|Gemfile|composer\.json|build\.gradle(\.kts)?|pom\.xml)$/

/**
 * Changed files since the merge base, as {path, status, blob}. Blob ids come from git, so a
 * commit and the same uncommitted content give the same fingerprint.
 * `head: null` reads the working tree (untracked files included).
 */
export function changedFiles({ base = config().base, head = null, cwd = ROOT } = {}) {
  const from = mergeBase(base, head || 'HEAD', cwd)
  const args = ['diff', '--no-renames', '--name-status', '-z', from]
  if (head) args.push(head)
  const fields = git(args, { cwd }).split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i < fields.length; i += 2) files.push({ status: fields[i][0], path: fields[i + 1] })
  if (!head) for (const path of untracked(cwd)) files.push({ status: 'A', path, untracked: true })
  const present = files.filter((f) => f.status !== 'D')
  if (head) for (const f of present) f.blob = git(['rev-parse', `${head}:${f.path}`], { cwd }).trim()
  else {
    // Only code is hashed: the fingerprint ignores documents, and large files would be slow.
    const code = present.filter((f) => isCode(f.path))
    const ids = code.length ? git(['hash-object', '--stdin-paths'], { cwd, input: code.map((f) => f.path).join('\n') + '\n' }).trim().split('\n') : []
    code.forEach((f, i) => { f.blob = ids[i] })
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1))
}
export const untracked = (cwd) => git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd }).split('\0').filter(Boolean)

/** One id for the exact content of every changed code file. Any edit gives another id. */
export function fingerprint(files) {
  const code = files.filter((f) => isCode(f.path))
  if (!code.length) return null
  const hash = createHash('sha256')
  for (const f of code) hash.update(`${f.path}\0${f.blob || 'deleted'}\n`)
  return hash.digest('hex').slice(0, 16)
}

/** @returns {{level: 'none'|'low'|'medium'|'high', reasons: string[], access: boolean, gate: boolean}} */
export function classify(files, changedLines = 0, c = config()) {
  const code = files.filter((f) => isCode(f.path, c))
  const product = code.filter((f) => !isTest(f.path, c) || isGate(f.path, c))
  const paths = product.map((f) => f.path)
  const gates = paths.filter((p) => isGate(p, c))
  const access = paths.filter((p) => matches(p, c.risk.access))
  const flags = { access: access.length > 0, gate: gates.length > 0 }
  const high = paths.filter((p) => gates.includes(p) || access.includes(p) || matches(p, c.risk.high))
  if (!code.length) return { level: 'none', reasons: ['documents only'], ...flags }
  if (high.length) return { level: 'high', reasons: high.slice(0, 5), ...flags }
  const medium = paths.filter((p) => matches(p, c.risk.medium))
  if (medium.length) return { level: 'medium', reasons: medium.slice(0, 5), ...flags }
  if (changedLines > c.risk.smallChangeLines && paths.some((p) => !DEPENDENCIES.test(p))) return { level: 'medium', reasons: [`${changedLines} changed lines`], ...flags }
  return { level: 'low', reasons: [code.length === 1 ? code[0].path : `${code.length} low-impact files`], ...flags }
}
export function countChangedLines({ base = config().base, head = null, cwd = ROOT } = {}) {
  const args = ['diff', '--no-renames', '--numstat', mergeBase(base, head || 'HEAD', cwd)]
  if (head) args.push(head)
  const counts = (path) => isCode(path) && !isTest(path) && !DEPENDENCIES.test(path)
  let total = 0
  for (const row of git(args, { cwd }).split('\n').filter(Boolean)) {
    const [added, removed, path] = row.split('\t')
    if (counts(path)) total += (Number(added) || 0) + (Number(removed) || 0)
  }
  if (!head) for (const path of untracked(cwd)) if (counts(path)) total += readFileSync(join(cwd, path), 'utf8').split('\n').length
  return total
}
export function snapshot(options = {}) {
  const files = changedFiles(options)
  return { files, id: fingerprint(files), risk: classify(files, countChangedLines(options)) }
}
export const needsAudit = (risk, c = config()) => c.audit.required && (risk.level === 'medium' || risk.level === 'high')

const commons = new Map()
/** The .git folder that all checkouts share. It does not move while a script runs, and a session start asks two dozen times. */
export function commonDir(cwd = ROOT) {
  if (!commons.has(cwd)) commons.set(cwd, resolve(cwd, git(['rev-parse', '--git-common-dir'], { cwd }).trim()))
  return commons.get(cwd)
}
/**
 * The checkout a hook is asked about. Hook commands stay with the folder the session started in, also
 * after it moved into a worktree; the input's cwd says where the work is. Another repository is not ours.
 */
export function checkoutOf(cwd, root = ROOT) {
  if (!cwd || !existsSync(cwd)) return root
  const common = (dir) => realpathSync(commonDir(dir))
  try { return common(cwd) === common(root) ? git(['rev-parse', '--show-toplevel'], { cwd }).trim() : root } catch { return root }
}
/** Receipts live inside .git: never committed, and closed to agent edits by the guard. */
export const RECEIPTS = 'ai-kit-receipts'
export function stateDir(cwd = ROOT) {
  const dir = join(commonDir(cwd), RECEIPTS)
  mkdirSync(dir, { recursive: true })
  return dir
}
export function readState(name, cwd = ROOT) {
  const path = join(stateDir(cwd), `${name}.json`)
  if (!existsSync(path)) return null
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}
export function writeState(name, value, cwd = ROOT) {
  writeFileSync(join(stateDir(cwd), `${name}.json`), JSON.stringify(value, null, 2))
}
