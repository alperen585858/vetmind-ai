// Shared helpers for the quality gates: what changed, how risky it is, and the receipts.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** True when this module is the script being run, also through a symlinked folder. */
export function isMain(url) {
  return !!process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url))
}

export function git(args, { cwd = ROOT, input, allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd, input, encoding: 'utf8', timeout: 20_000, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (allowFail) return ''
    throw new Error(`git ${args.join(' ')}: ${String(error.stderr || error.message).trim()}`)
  }
}

export function mergeBase(base = 'origin/main', head = 'HEAD', cwd = ROOT) {
  return git(['merge-base', base, head], { cwd }).trim()
}

/** Files that cannot change how the product or its gates behave. */
const NOT_CODE = [/\.(md|pdf|txt|png|jpe?g|webp|svg)$/i, /^docs\//, /^tsconfig\.tsbuildinfo$/, /^[^/]+\.html$/, /^LICENSE/]
const CODE_EXCEPTIONS = [/^\.claude\//, /^CLAUDE\.md$/, /^index\.html$/, /^docs\/AI_MIMARISI\.md$/, /^backend\/(requirements[^/]*|mypy-baseline)\.txt$/, /requirements\.txt$/, /^backend\/app\//]
export const isCode = (path) => CODE_EXCEPTIONS.some((re) => re.test(path)) || !NOT_CODE.some((re) => re.test(path))

/**
 * Changed files since the merge base, as {path, status, blob}. Blob ids come from git, so a
 * commit and the same uncommitted content give the same fingerprint.
 * `head: null` reads the working tree (untracked files included).
 */
export function changedFiles({ base = 'origin/main', head = null, cwd = ROOT } = {}) {
  const from = mergeBase(base, head || 'HEAD', cwd)
  const args = ['diff', '--no-renames', '--name-status', '-z', from]
  if (head) args.push(head)
  const fields = git(args, { cwd }).split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i < fields.length; i += 2) files.push({ status: fields[i][0], path: fields[i + 1] })
  if (!head) {
    for (const path of git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd }).split('\0').filter(Boolean)) {
      files.push({ status: 'A', path, untracked: true })
    }
  }
  const present = files.filter((f) => f.status !== 'D')
  if (head) {
    for (const f of present) f.blob = git(['rev-parse', `${head}:${f.path}`], { cwd }).trim()
  } else {
    // Only code is hashed: the fingerprint ignores documents, and large PDFs would be slow.
    const code = present.filter((f) => isCode(f.path))
    const ids = code.length
      ? git(['hash-object', '--stdin-paths'], { cwd, input: code.map((f) => f.path).join('\n') + '\n' }).trim().split('\n')
      : []
    code.forEach((f, i) => { f.blob = ids[i] })
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1))
}

export function fingerprint(files) {
  const code = files.filter((f) => isCode(f.path))
  if (!code.length) return null
  const hash = createHash('sha256')
  for (const f of code) hash.update(`${f.path}\0${f.blob || 'deleted'}\n`)
  return hash.digest('hex').slice(0, 16)
}

export const isTest = (path) =>
  /(^|\/)(tests?|e2e)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)test_[^/]+\.py$/.test(path)

/** Changing these changes what "passed" means. */
export const GATE_FILES = [
  /^\.github\/workflows\//, /^\.claude\/(settings\.json|hooks\/|agents\/|skills\/|rules\/)/, /^\.githooks\//, /^\.ai-kit\//, /^CLAUDE\.md$/, /^scripts\/(quality\/|check-bundle|run_regression_gate)/,
  /^(eslint|vitest|playwright)\.config\./, /^tsconfig\.json$/, /^backend\/(pytest\.ini|ruff\.toml|mypy\.ini|mypy-baseline\.txt|scripts\/(mypy_gate|parallel_tests|test_shard)\.py|tests\/conftest\.py)$/,
]
/** Who may see or do what. The owner confirms these merges in person. */
export const ACCESS_FILES = [
  /^backend\/app\/(auth|security)\//, /^backend\/app\/api\/(auth|deps)\.py$/, /^src\/shared\/auth\//, /^src\/shared\/shell\/routing\.tsx$/,
]
const HIGH = [
  ...GATE_FILES, ...ACCESS_FILES,
  /^backend\/migrations\//, /^backend\/app\/(storage|dicom|ingest|validation|workers)\//, /^backend\/app\/(settings|main|container|http_policy|patients_backfill)\.py$/, /^backend\/alembic\.ini$/,
  /^backend\/app\/api\/(cases|reports|report_links|workflow|pacs|documents|dicom|peer_review|training_export|patients|admin_\w+)\.py$/,
  /^backend\/app\/services\/(repository|sqlite_repository|report_|case_|patient|care_alerts|workflow|dicom_service|pdf_report|critical|radiologist_assign)/,
  /^(backend\/)?(Dockerfile|docker)/, /^scripts\/(backup|restore)\.sh$/,
]
const MEDIUM = [/^backend\/app\//, /^backend\/scripts\//, /^src\/shared\//, /^src\/app\//, /^src\/features\/(auth|expert|reports|care|cases|patients|dicom)\//, /^(ml|evaluation)\//, /^vite\.config\.ts$/]
const DEPENDENCIES = /(^|\/)(package(-lock)?\.json|requirements[^/]*\.txt)$/
const SMALL_UI_CHANGE = 80

/** @returns {{level: 'none'|'low'|'medium'|'high', reasons: string[], access: boolean, gate: boolean}} */
export function classify(files, changedLines = 0) {
  const code = files.filter((f) => isCode(f.path))
  const product = code.filter((f) => !isTest(f.path) || GATE_FILES.some((re) => re.test(f.path)))
  const hit = (rules) => product.filter((f) => rules.some((re) => re.test(f.path))).map((f) => f.path)
  const high = hit(HIGH)
  const access = hit(ACCESS_FILES).length > 0
  const gate = hit(GATE_FILES).length > 0
  if (!code.length) return { level: 'none', reasons: ['documents only'], access, gate }
  if (high.length) return { level: 'high', reasons: high.slice(0, 5), access, gate }
  const medium = hit(MEDIUM)
  if (medium.length) return { level: 'medium', reasons: medium.slice(0, 5), access, gate }
  // Version bumps alone are judged by the full CI run, npm-audit and pip-audit.
  const other = product.filter((f) => !DEPENDENCIES.test(f.path))
  if (other.length && changedLines > SMALL_UI_CHANGE) return { level: 'medium', reasons: [`${changedLines} changed lines`], access, gate }
  return { level: 'low', reasons: [code.length === 1 ? code[0].path : `${code.length} low-impact files`], access, gate }
}

export function countChangedLines({ base = 'origin/main', head = null, cwd = ROOT } = {}) {
  const args = ['diff', '--no-renames', '--numstat', mergeBase(base, head || 'HEAD', cwd)]
  if (head) args.push(head)
  let total = 0
  for (const row of git(args, { cwd }).split('\n').filter(Boolean)) {
    const [added, removed, path] = row.split('\t')
    if (isCode(path) && !isTest(path) && !DEPENDENCIES.test(path) && !path.startsWith('src/i18n/')) total += (Number(added) || 0) + (Number(removed) || 0)
  }
  if (!head) {
    for (const path of git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd }).split('\0').filter(Boolean)) {
      if (isCode(path) && !isTest(path)) total += readFileSync(join(cwd, path), 'utf8').split('\n').length
    }
  }
  return total
}

/**
 * The checkout a hook is asked about. Hook commands stay with the folder the session started in, also
 * after it moved into a worktree; the input's cwd says where the work is. Another repository is not ours.
 */
export function checkoutOf(cwd, root = ROOT) {
  if (!cwd || !existsSync(cwd)) return root
  const common = (dir) => realpathSync(resolve(dir, git(['rev-parse', '--git-common-dir'], { cwd: dir }).trim()))
  try { return common(cwd) === common(root) ? git(['rev-parse', '--show-toplevel'], { cwd }).trim() : root } catch { return root }
}
/** Receipts live inside .git: never committed, shared by nobody, and closed to agent edits by guard.mjs. */
export function stateDir(cwd = ROOT) {
  const dir = resolve(cwd, git(['rev-parse', '--git-common-dir'], { cwd }).trim(), 'quality-gate')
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

export function snapshot(options = {}) {
  const files = changedFiles(options)
  return { files, id: fingerprint(files), risk: classify(files, countChangedLines(options)) }
}
export const needsAudit = (risk) => risk.level === 'medium' || risk.level === 'high'
