#!/usr/bin/env node
// PreToolUse guard. Denies what must never happen, asks the owner about what cannot be undone,
// and lets a pull request merge only when its checks and its independent review are on record.
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkoutOf, needsAudit, readState, snapshot, git, ROOT, isMain } from '../../scripts/quality/lib.mjs'

/** Splits a shell line into commands of words. Quotes are removed but mark the word as quoted text. */
export function parse(line) {
  const text = line.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, ' ')
  const commands = []
  let words = []
  let word = null
  const endWord = () => { if (word !== null) words.push(word); word = null }
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = [] }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') { word = (word ?? '') + (text[++i] ?? ''); continue }
    if (c === "'" || c === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1
      const inner = text.slice(i + 1, end)
      if (c === '"') for (const m of inner.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)) commands.push(...parse(m[1] ?? m[2]))
      word = (word ?? '') + inner
      i = end
      continue
    }
    if (c === '$' && text[i + 1] === '(') { word = word ?? ''; endCommand(); i++; continue }
    if (/[;&|\n()`{}]/.test(c)) {
      // "2>&1" and "&>" are redirections, not separators.
      if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) { word = (word ?? '') + c; continue }
      endCommand(); continue
    }
    if (/\s/.test(c)) { endWord(); continue }
    word = (word ?? '') + c
  }
  endCommand()
  return commands.map(strip).filter((w) => w.length)
}
const WRAPPERS = new Set(['sudo', 'command', 'exec', 'time', 'nohup', 'env', 'then', 'do', 'else', 'if', '!', 'xargs', 'while', 'until'])
function strip(words) {
  let i = 0
  while (i < words.length && (WRAPPERS.has(words[i]) || /^\w+=/.test(words[i]) || (i > 0 && WRAPPERS.has(words[i - 1]) && words[i].startsWith('-')))) i++
  return words.slice(i)
}

/** gh words without its options, which may stand anywhere: gh -R owner/repo pr merge 5. */
function ghWords(args) {
  const words = []
  for (let i = 0; i < args.length; i++) {
    if (/^(-R|--repo|--hostname)$/.test(args[i])) i++
    else if (!args[i].startsWith('-')) words.push(args[i])
  }
  return words
}

const deny = (reason) => ({ decision: 'deny', reason })
const ask = (reason) => ({ decision: 'ask', reason })
const SQL = /\b(drop\s+(table|database|schema|column)|truncate\s|delete\s+from|alter\s+table)\b/i
const SAFE_RM = /^(\.\/)?(node_modules|dist|dist-share|test-results|e2e-report|e2e\/\.data|coverage|\.ruff_cache|\.mypy_cache|\.pytest_cache)|__pycache__|^\/private\/tmp\/|^\/tmp\/|^\/var\/folders\/|^\$(S|TMPDIR|SCRATCH)\b/

const currentBranch = () => git(['branch', '--show-current'], { allowFail: true }).trim()
/** Index of the git subcommand, after global options such as -C dir and -c key=value. */
function subcommandAt(args) {
  let i = 0
  while (args[i]?.startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1
  return i
}
function judgeGit(args, branch) {
  const i = subcommandAt(args)
  if (args.slice(0, i).some((a) => /core\.hookspath/i.test(a))) return deny('The repository hooks stay on.')
  const [sub, ...rest] = args.slice(i)
  const has = (...flags) => rest.some((a) => flags.includes(a))
  const short = (letter) => rest.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(letter))
  if ((sub === 'commit' || sub === 'push' || sub === 'merge') && (has('--no-verify') || (sub === 'commit' && short('n')))) return deny('Hooks must not be skipped. Fix what the hook reports.')
  if (sub === 'config' && rest.some((a) => /core\.hookspath/i.test(a)) && !rest.includes('.githooks') && !has('--get')) return deny('The repository hooks stay on.')
  if (sub === 'push') {
    const refs = rest.filter((a) => !a.startsWith('-')).slice(1)
    if (refs.some((r) => /^\+?(.*:)?(refs\/heads\/)?(main|master)$/.test(r)) || has('--all', '--mirror')
      || (/^(main|master)$/.test(branch()) && (!refs.length || refs.includes('HEAD')) && !has('--tags', '--delete', '-d'))) return deny('main only changes through a pull request.')
    if (short('f') || rest.some((a) => a.startsWith('--force')) || refs.some((r) => r.startsWith('+'))) return ask('Force push rewrites the remote branch.')
    if (has('--delete', '-d') || refs.some((r) => r.startsWith(':'))) return ask('Deletes a remote branch.')
  }
  if (sub === 'reset' && has('--hard')) return ask('git reset --hard discards uncommitted work.')
  if (sub === 'clean' && (short('f') || has('--force'))) return ask('git clean permanently deletes untracked files.')
  if (sub === 'branch' && (short('D') || (has('--delete', '-d') && has('--force')))) return ask('Deletes a branch that may not be merged.')
  const folder = (a) => !a.startsWith('-') && !/\.\w+$/.test(a)
  if (sub === 'switch' && has('-f', '--force', '--discard-changes')) return ask('Discards uncommitted work.')
  if (sub === 'checkout' && (rest.includes('.') || has('-f', '--force') || (has('--') && rest.slice(rest.indexOf('--') + 1).some(folder)))) return ask('Discards uncommitted work.')
  if (sub === 'restore' && rest.some(folder) && !has('--staged', '-S')) return ask('Discards uncommitted work.')
  if (sub === 'stash' && ['drop', 'clear'].includes(rest[0])) return ask('Deletes stashed work.')
  if (sub === 'filter-branch' || sub === 'filter-repo' || (sub === 'reflog' && rest[0] === 'expire')) return ask('Rewrites history.')
  return null
}

const RECEIPTS = /quality-gate\/|\.git\/quality-gate/
const READERS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'jq', 'wc', 'git'])
const touchesReceipts = ([command, ...args]) => [command, ...args].some((w) => RECEIPTS.test(w)) && !(READERS.has(command.split('/').pop()) && !args.some((w) => /(^|[^2&])>/.test(w)))
/** The kit's own refusal trusts a variable that a command can clear, so its acting parts ask here. */
const ACTING_KIT = /(^|\/)(autopilot|evolve|experiment|loop)\.mjs$/
const AUDITOR_READS = new Set(['status', 'diff', 'log', 'show', 'blame', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'merge-base', 'cat-file', 'branch'])
/**
 * The agent behind the investigate skill looks things up and can do nothing else. A list of what
 * is forbidden always leaks, so this is the short list of what is possible: git reads, which see
 * tracked files only, the where lookup, and filters that get no file name.
 */
const LOOKUP = 'Explore'
const NO_LOOKUP = deny('This agent only looks things up. Use: node scripts/quality/where.mjs "<term>", git grep / ls-files / log / show / diff with common options, filters such as "| head -50", and the Read tool for files. Nothing else runs.')
/** Exact options per command: git accepts shortened names, so a list of refused ones never closes. */
const HISTORY = /^-(\d+|n\d*|[pswbiEF]|[MC]\d*|U\d+|[GSL].*)$/
const LOOKUP_GIT = { log: HISTORY, show: HISTORY, diff: HISTORY, grep: /^-([nilchHwEFPGpWveI]+|[ABCm]\d*)$/, 'ls-files': /^-[cst]$/, 'ls-tree': /^-[rtd]+$/, 'rev-parse': /^$/, 'merge-base': /^$/ }
const GIT_LONG = new Set(['', 'oneline', 'stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'patch', 'no-patch', 'merges', 'no-merges', 'first-parent', 'reverse', 'graph', 'all', 'follow', 'cached', 'format', 'pretty', 'date', 'since', 'until', 'author', 'grep', 'diff-filter', 'unified', 'max-count', 'count', 'line-number', 'ignore-case', 'files-with-matches', 'fixed-strings', 'extended-regexp', 'perl-regexp', 'word-regexp', 'function-context', 'show-function', 'heading', 'break', 'and', 'or', 'not', 'no-color', 'short', 'abbrev-ref', 'abbrev-commit', 'show-toplevel'])
/** One spelling per folder: c:\\x, C:/x and /c/x (Git Bash) are the same Windows path. */
const samePath = (p) => {
  const slash = p.replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').replace(/\/$/, '')
  return /^[a-z]:\//i.test(slash) ? slash.toLowerCase() : slash
}
export function judgeLookup(line, root = ROOT) {
  const bare = line.replace(/'[^']*'/g, 'q').replace(/"(?:[^"$`\\]|\\[^"$`\\\n])*"/g, 'q').replace(/2>&1|2>\s*\/dev\/null/g, '')
  // Expansions, redirections, assignments and escapes can turn an allowed command into another one.
  if (/[$`<>\\{}()#!]|(^|[\s;&|])\w+=/.test(bare)) return NO_LOOKUP
  // parse() looks through these words; xargs would hand an allowed command paths nobody checked.
  if (bare.split(/[;&|\n]/).some((part) => WRAPPERS.has(part.trim().split(/\s/)[0]))) return NO_LOOKUP
  for (const [command, ...args] of parse(line)) {
    if (command === 'echo') continue
    if (command === 'cd' && args.length === 1 && samePath(args[0]) === samePath(root)) continue
    if (command === 'node' && [args[0] ?? '', samePath(args[0] ?? '').replace(`${samePath(root)}/`, '')].includes('scripts/quality/where.mjs')) continue
    if (command === 'npm' && /^run (-s )?where( |$)/.test(args.join(' '))) continue
    if (['head', 'tail', 'wc', 'cut'].includes(command) && args.every((a, i) => /^-[\w,-]*$/.test(a) || (/^[\d,-]+$/.test(a) && /^-[ncf]$/.test(args[i - 1] ?? '')))) continue
    if (command === 'git') {
      const [sub, ...rest] = args[0] === '--no-pager' ? args.slice(1) : args
      const short = Object.hasOwn(LOOKUP_GIT, sub ?? '') ? LOOKUP_GIT[sub] : null
      const known = (o) => (o.startsWith('--') ? GIT_LONG.has(o.slice(2).split('=')[0]) : short.test(o))
      // "git diff /dev/null file" compares files git does not know.
      const outside = rest.some((o) => /^[/~]/.test(o) || /(^|\/)\.\.(\/|$)/.test(o))
      if (short && !outside && rest.every((o) => !o.startsWith('-') || known(o))) continue
    }
    return NO_LOOKUP
  }
  return null
}
/** Files the lookup agent may open: the project and session logs, never secrets or patient data, by real path. */
export function judgeRead(path, { agent = null, root = ROOT, cwd = root } = {}) {
  if (agent !== LOOKUP) return null
  // Forward slashes on Windows too: the rules below are written with "/".
  const real = (p) => { try { return realpathSync(p).replace(/\\/g, '/') } catch { return p.replace(/\\/g, '/') } }
  const full = real(resolve(cwd, (path || '').replace(/^~(?=\/|$)/, homedir()))).toLowerCase()
  const base = real(root).toLowerCase()
  const inside = full.startsWith(`${base}/`) ? full.slice(base.length + 1) : null
  if (/(^|\/)\.env(?!\.example$)[^/]*$/.test(full) || /\/docker-compose\.protected\.yml$/.test(full) || /\.(dcm|sqlite3?|pem|key)$/.test(full)) return deny('Secrets and real patient data are not part of an investigation.')
  if (inside === null) return full.startsWith('/private/tmp/claude-') ? null : NO_LOOKUP
  return /^(backend\/data|backend\/eval\/vrm|eval\/vrm|backups|\.git)(\/|$)/.test(inside) ? deny('Secrets and real patient data are not part of an investigation.') : null
}

export function judgeCommand(line, { agent = null, branch = currentBranch } = {}) {
  if (agent === LOOKUP) return judgeLookup(line)
  const found = []
  const commands = parse(line)
  // Text written into a file may name the receipts; a command word or an inline script may not.
  const scripts = [...line.matchAll(/^(.*)<<-?\s*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n\s*\3(?=\n|$)/gm)]
    .filter((m) => /(^|[\s;&|/])(python[\d.]*|node|perl|ruby|bash|sh|zsh)\s/.test(m[1])).map((m) => m[4])
  if (commands.some(touchesReceipts) || scripts.some((body) => RECEIPTS.test(body))) found.push(deny('Receipts are written only by verify.mjs and the auditor hook. Read them with: npm run verify -- --status'))
  for (const [command, ...args] of commands) {
    const name = command.split('/').pop()
    if (agent === 'auditor') {
      const sub = args[subcommandAt(args)]
      if ((name === 'git' && !AUDITOR_READS.has(sub)) || ['rm', 'mv', 'cp', 'tee', 'touch', 'gh', 'patch', 'ln'].includes(name) || (['sed', 'perl'].includes(name) && args.some((a) => /^-[a-z]*i/.test(a)))) {
        found.push(deny('The auditor reviews and never changes anything.'))
      }
    }
    if (!READERS.has(name) && [command, ...args].some((w) => ACTING_KIT.test(w))) found.push(ask('Autonomous work and changes of the way of working are off in VetMind (docs/engineering/AI_KIT.md). Only the owner starts them.'))
    if (name === 'git') found.push(judgeGit(args, branch))
    if (['bash', 'sh', 'zsh'].includes(name) && args.some((a) => /^-\w*c$/.test(a))) found.push(judgeCommand(args[args.findIndex((a) => /^-\w*c$/.test(a)) + 1] ?? '', { agent, branch }))
    if (name === 'eval') found.push(judgeCommand(args.join(' '), { agent, branch }))
    if (name === 'rm' && args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === '--recursive') && args.some((a) => !a.startsWith('-') && (!SAFE_RM.test(a) || a.includes('..')))) found.push(ask('Permanently deletes a folder outside the build and cache folders.'))
    if (name === 'find' && (args.includes('-delete') || args.some((a, i) => /^-(exec|execdir|ok)$/.test(a) && /(^|\/)rm$/.test(args[i + 1] ?? '')))) found.push(ask('Permanently deletes the files it finds.'))
    if (name === 'alembic' && args.includes('downgrade')) found.push(ask('A downgrade can drop columns and their data.'))
    if (['psql', 'sqlite3', 'mysql'].includes(name) && SQL.test(line)) found.push(ask('Destructive SQL.'))
    if (['dropdb', 'pg_restore'].includes(name) || /(^|\/)restore\.sh$/.test(command) || args.some((a) => /scripts\/restore\.sh$/.test(a))) found.push(ask('Replaces or drops a database.'))
    if ((name === 'docker' || name === 'docker-compose') && ((args.includes('down') && args.some((a) => a === '-v' || a === '--volumes')) || (args[0] === 'volume' && ['rm', 'prune'].includes(args[1])) || (args[0] === 'system' && args[1] === 'prune'))) found.push(ask('Deletes stored data volumes.'))
    if (['vercel', 'netlify', 'flyctl', 'kubectl', 'ansible-playbook'].includes(name) || (name === 'npm' && args[0] === 'publish')) found.push(ask('Deploys or publishes outside this machine.'))
    if (['scp', 'rsync', 'sftp'].includes(name) && args.some((a) => /^[^/]+:/.test(a))) found.push(ask('Copies files to another machine.'))
    if (name === 'ollama' && ['serve', 'run'].includes(args[0])) found.push(deny('No local model runs on this 8 GB Mac.'))
    if (name === 'gh') {
      const [group, action] = ghWords(args)
      if (group === 'pr' && action === 'merge' && agent !== 'auditor') {
        const rest = args.filter((a, i) => i !== args.indexOf('pr') && i !== args.indexOf('merge'))
        found.push(judgeMerge(rest))
      }
      if (group === 'api' && args.some((a) => /pulls\/\d+\/merge|\/merges$|git\/refs|mergePullRequest|mergeBranch|updateRef/.test(a))) found.push(deny('Merge with: gh pr merge'))
      if ((group === 'release' && action !== 'list' && action !== 'view') || (group === 'repo' && ['delete', 'edit', 'archive', 'rename'].includes(action)) || group === 'secret') found.push(ask('Changes the public repository itself.'))
    }
  }
  return found.find((f) => f?.decision === 'deny') ?? found.find((f) => f) ?? null
}

/** Pure part, so it can be tested without GitHub. */
export function mergeVerdict({ checks, current, audit }) {
  const bad = checks.filter((c) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.state))
  if (!checks.length) return deny('No CI checks are recorded for this pull request.')
  if (bad.length) return deny(`CI is not green: ${bad.map((c) => `${c.name} (${c.state || 'pending'})`).join(', ')}`)
  if (needsAudit(current.risk) && !(audit?.id === current.id && audit.verdict === 'APPROVE')) return deny(`Risk is ${current.risk.level} (${current.risk.reasons.join(', ')}): the auditor agent must approve exactly this content (fingerprint ${current.id}) first.`)
  if (current.risk.access) return ask('This pull request changes who can sign in or see what. Confirm the merge.')
  if (current.destructiveMigration) return ask('This pull request has a migration that drops or rewrites data. Confirm the merge.')
  return null
}
function judgeMerge(args) {
  if (args.includes('--admin')) return deny('Required checks are not bypassed.')
  if (args.includes('--auto')) return deny('Merge after the checks have finished, not with --auto.')
  // Only a number in first place: a branch name or another repository would be checked as the wrong PR.
  const number = args[0]
  if (!/^\d+$/.test(number ?? '') || args.some((a) => /^(-R|--repo)/.test(a))) return deny('Name the pull request by number: gh pr merge <number> --merge')
  try {
    const env = { ...process.env, PATH: `${process.env.PATH}:${join(homedir(), '.local/bin')}`, GH_CONFIG_DIR: process.env.GH_CONFIG_DIR || join(homedir(), '.gh-config') }
    const pr = JSON.parse(execFileSync('gh', ['pr', 'view', number, '--json', 'number,headRefOid,baseRefName,statusCheckRollup'], { cwd: ROOT, env, encoding: 'utf8', timeout: 30000 }))
    git(['fetch', '--quiet', 'origin', pr.baseRefName, `pull/${pr.number}/head`])
    const range = { base: `origin/${pr.baseRefName}`, head: pr.headRefOid }
    const current = snapshot(range)
    current.destructiveMigration = current.files.filter((f) => /^backend\/migrations\/versions\/.*\.py$/.test(f.path) && f.status !== 'D')
      .some((f) => /\b(drop_(table|column|constraint)|DROP\s|DELETE\s+FROM|TRUNCATE)/i.test(git(['show', `${range.head}:${f.path}`]).split(/def downgrade/)[0]))
    const checks = pr.statusCheckRollup.map((c) => ({ name: c.name || c.context, state: c.conclusion || c.state || c.status }))
    return mergeVerdict({ checks, current, audit: current.id && readState(`audit-${current.id}`) })
  } catch (error) {
    return deny(`Could not check the pull request, so it stays open: ${String(error.message).split('\n')[0]}`)
  }
}

export function judgeFile(path, { agent = null } = {}) {
  if (agent === LOOKUP) return NO_LOOKUP
  if (agent === 'auditor') return deny('The auditor reviews and never changes anything.')
  if (/\/\.git\//.test(path)) return deny('Files under .git, including the receipts, are not edited by hand.')
  if (/\/\.env(\.(?!example)[^/]*)?$/.test(path) || /docker-compose\.protected\.yml$/.test(path)) return ask('This file holds real secrets.')
  if (/\/\.ai-kit\//.test(path)) return ask('These files say how much the agent may do by itself.')
  if (/\/backend\/(data|eval\/vrm)\/|\/backups\//.test(path)) return ask('This folder can hold real patient data.')
  return null
}

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const agent = input.agent_type || null
  // No input at all is an error and blocks, except for reading, which only the lookup agent is limited in.
  const given = input.tool_input ?? (['Read', 'Grep', 'Glob'].includes(input.tool_name) ? {} : null)
  const path = given.file_path || given.notebook_path || ''
  const branch = () => git(['branch', '--show-current'], { allowFail: true, cwd: checkoutOf(input.cwd) }).trim()
  const verdict = input.tool_name === 'Bash' ? judgeCommand(given.command || '', { agent, branch })
    : input.tool_name === 'Read' ? judgeRead(path, { agent, cwd: input.cwd || ROOT })
    // Their patterns override .gitignore, so a search could end in a private folder.
    : ['Grep', 'Glob'].includes(input.tool_name) ? (agent === LOOKUP ? NO_LOOKUP : null)
    : judgeFile(path, { agent })
  if (verdict) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason } }))
}
if (isMain(import.meta.url)) {
  // Only exit code 2 blocks the call, so any error in the guard ends there.
  try { main() } catch (error) { console.error(`The command guard failed, so the call is blocked: ${error.message}`); process.exit(2) }
}
