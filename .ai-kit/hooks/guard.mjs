#!/usr/bin/env node
// PreToolUse guard. Denies what must never happen, asks the owner about what cannot be undone,
// and lets a pull request merge only when its checks and its independent review are on record.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { CONFIG_PATH, RECEIPTS, ROOT, checkoutOf, config, git, isMain, isPrivate, matches, needsAudit, readState, snapshot } from '../lib.mjs'
import { RUN_COMMANDS, barred, barredAgent, barredCommand, barredHelper, barredShare, START_FLAGS, describe, ghWords, join as joinRun, limitsOf, overdue, paused, runOf, sharing, step, subcommandAt } from '../limits.mjs'
import { load, options, save, shortId } from '../state.mjs'

/** Splits a shell line into commands of words. Quotes are removed; redirections are kept apart, as `redirects`. */
export function parse(line) {
  const text = line.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, ' ')
  const commands = []
  let words = []
  let word = null
  let redirects = []
  // 'in': this word is a redirection. 'target': the next one is the file it names.
  let redirect = null
  // True right after an unquoted < or >, where & and | belong to it and the file name is still to come.
  let operator = false
  const endWord = () => {
    if (word === null) return
    if (redirect) redirects.push(word); else words.push(word)
    redirect = redirect === 'in' && operator ? 'target' : null
    operator = false
    word = null
  }
  const endCommand = () => {
    endWord()
    if (words.length || redirects.length) commands.push(Object.assign(words, { redirects }))
    words = []; redirects = []; redirect = null
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    // Backslash and line end continue the line; every other escaped character is text.
    if (c === '\\' && text[i + 1] === '\n') { i++; continue }
    if (c === '\\') { word = (word ?? '') + (text[++i] ?? ''); operator = false; continue }
    if (c === "'" || c === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1
      const inner = text.slice(i + 1, end)
      if (c === '"') for (const m of inner.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)) commands.push(...parse(m[1] ?? m[2]))
      word = (word ?? '') + (c === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner)
      operator = false
      i = end
      continue
    }
    if (c === '$' && text[i + 1] === '(') { word = word ?? ''; endCommand(); i++; continue }
    if (/[;&|\n()`{}]/.test(c)) {
      // "2>&1" and "&>" are redirections, not separators.
      if (c === '&' && text[i + 1] === '>') { endWord(); word = c; continue }
      if ((c === '&' || c === '|') && operator) { word = (word ?? '') + c; continue }
      endCommand(); continue
    }
    if (/\s/.test(c)) { endWord(); continue }
    if (/[<>]/.test(c)) {
      // In "main>log" the word ends before the redirection; in "2>log" the number belongs to it.
      if (word !== null && redirect !== 'in' && !/^(\d+|&)$/.test(word)) endWord()
      redirect = 'in'
      operator = true
    } else operator = false
    word = (word ?? '') + c
  }
  endCommand()
  return commands.map(strip).filter((w) => w.length).flatMap((w) => [w, ...started(w)])
}
const WRAPPERS = new Set(['sudo', 'command', 'builtin', 'exec', 'time', 'nohup', 'env', 'then', 'do', 'else', 'if', '!', 'xargs', 'while', 'until', 'timeout', 'gtimeout', 'nice', 'ionice', 'caffeinate', 'stdbuf', 'setsid', 'npx', 'bunx'])
/** The command without words that only start another one. */
function strip(words) {
  let i = 0
  // Behind such a word: its options, a time or number, and a signal. "timeout -s KILL 60 git push" is a push.
  while (i < words.length && (WRAPPERS.has(words[i].split('/').pop()) || /^\w+=/.test(words[i]) || (i > 0 && /^(-.*|\d+(\.\d+)?[smhd]?|(SIG)?(KILL|TERM|INT|HUP))$/.test(words[i])) || (i > 1 && /^(-u|-g|--user|--group|--unset)$/.test(words[i - 1])))) i++
  const { redirects = [], runner = false } = words
  const left = words.slice(i)
  return Object.assign(left.length || !redirects.length ? left : [':'], { redirects, runner })
}
const RUNTIMES = /^(node|nodejs|bun|deno|tsx)$/i
/**
 * run.mjs starts the command it is given, so that one is judged as well. An option of node can have any
 * value, so whatever follows a word that could be run.mjs counts, next to the whole command itself.
 */
function started(words) {
  if (!RUNTIMES.test(words[0]?.split('/').pop() ?? '')) return []
  return words.flatMap((w, i) => (i && /(^|\/)run\.mjs$/i.test(w) && i < words.length - 1 ? [Object.assign(strip(words.slice(i + 1)), { runner: true })] : []))
}

/** Every command of a line, also those inside "sh -c", "eval" and run.mjs. */
const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'ksh']
export function commandsIn(line, depth = 4) {
  const fed = depth ? [...line.matchAll(/^(.*)<<-?\s*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n\s*\3(?=\n|$)/gm)].filter((m) => /(^|[\s;&|/])(bash|sh|zsh|dash|ksh)\s/.test(m[1])).flatMap((m) => commandsIn(m[4], depth - 1)) : []
  return fed.concat(parse(line).flatMap((words) => {
    const name = words[0].split('/').pop()
    const at = SHELLS.includes(name) ? words.findIndex((a) => /^-\w*c$/.test(a)) : -1
    const inner = name === 'eval' ? words.slice(1).join(' ') : at > 0 ? words[at + 1] ?? '' : ''
    return [words, ...(inner && depth ? commandsIn(inner, depth - 1) : [])]
  }))
}

const deny = (reason) => ({ decision: 'deny', reason })
const ask = (reason) => ({ decision: 'ask', reason })
const SQL = /\b(drop\s+(table|database|schema|column)|truncate\s|delete\s+from|alter\s+table)\b/i
const TEMPORARY = /(^|\/)__pycache__\/?$|^\/private\/tmp\/.|^\/tmp\/.|^\/var\/folders\/.|^\$TMPDIR\/./
const safeToDelete = (path, folders) => !path.includes('..') && (TEMPORARY.test(path) || folders.some((f) => { const p = path.replace(/^\.\//, ''); return p === f || p.startsWith(`${f}/`) }))

/** The branch of the checkout a command works in. A folder that is unknown or not ours counts as the main one. */
const branchIn = (dir) => git(['branch', '--show-current'], { allowFail: true, cwd: checkoutOf(dir) }).trim()
const folderFrom = (dir, path) => resolve(dir, path.replace(/^~(?=\/|$)/, homedir()))
/**
 * Every folder a command of this line may run in. Only "cd X && ..." at the start is certain, and only
 * without a background job, which takes the cd with it. Subshells, pipes, popd and conditions are not followed: then each folder that is named counts, and so does the first.
 */
function foldersOf(line, commands, cwd) {
  const moves = commands.filter(([name]) => ['cd', 'pushd'].includes(name)).map(([, ...args]) => args.find((a) => !/^-[LPe@]+$/.test(a)) ?? '~')
  const background = line.replace(/&&|[<>]&|&>/g, '').includes('&')
  if (moves.length === 1 && !background && /^\s*cd\s[^;&|()`\n]*&&/.test(line) && !commands.some(([name]) => name === 'popd')) return [folderFrom(cwd, moves[0])]
  const all = new Set([cwd])
  for (const to of moves) for (const from of [...all].slice(0, 50)) all.add(folderFrom(from, to))
  return [...all]
}
function judgeGit(args, branchOf, main, folders, elsewhere) {
  const i = subcommandAt(args)
  const unknown = elsewhere || args.slice(0, i).some((a) => /^--(git-dir|work-tree)\b/.test(a))
  const onMain = () => unknown || folders.some((from) => main.includes(branchOf(args.slice(0, i).reduce((dir, a, n) => (a === '-C' ? folderFrom(dir, args[n + 1] ?? '') : dir), from))))
  if (args.slice(0, i).some((a) => /core\.hookspath/i.test(a))) return deny('The repository hooks stay on.')
  const [sub, ...rest] = args.slice(i)
  const has = (...flags) => rest.some((a) => flags.includes(a))
  const short = (letter) => rest.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(letter))
  if ((sub === 'commit' || sub === 'push' || sub === 'merge') && (has('--no-verify') || (sub === 'commit' && short('n')))) return deny('Hooks must not be skipped. Fix what the hook reports.')
  if (sub === 'config' && rest.some((a) => /core\.hookspath/i.test(a)) && !rest.includes('.ai-kit/githooks') && !has('--get')) return deny('The repository hooks stay on. To read the setting: git config --get core.hooksPath')
  if (sub === 'push') {
    const refs = rest.filter((a) => !a.startsWith('-')).slice(1)
    if (refs.some((r) => main.includes(r.replace(/^\+/, '').split(':').pop().replace(/^refs\/heads\//, ''))) || has('--all', '--mirror')
      || (onMain() && (!refs.length || refs.includes('HEAD')) && !has('--tags', '--delete', '-d'))) return deny(`${main.join(' and ')} only change through a pull request.`)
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

// The state of a run counts as a receipt: whoever could write it could give itself more time.
const RECEIPT_PATH = new RegExp(`${RECEIPTS}|ai-kit-learning|ai-kit-[lr]\\w*[*?[]`)
const READERS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'jq', 'wc', 'git', 'rg', 'gh'])
const onlyReads = (words) => READERS.has(words[0].split('/').pop()) || (words[0] === 'sed' && words[1] === '-n' && /^[\d,$]+p$/.test(words[2] ?? '') && !words.some((w) => /^-\w*i/.test(w))) || (words[0] === 'node' && /(^|\/)where\.mjs$/.test(words[1] ?? ''))
const touchesReceipts = (words) => [...words, ...words.redirects].some((w) => RECEIPT_PATH.test(w))
  && !(onlyReads(words) && !words.redirects.some((w) => RECEIPT_PATH.test(w) || /(^|[^2&])>/.test(w)))
const AUDITOR_READS = new Set(['status', 'diff', 'log', 'show', 'blame', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'merge-base', 'cat-file', 'branch'])
/**
 * The agent behind the investigate skill looks things up and can do nothing else. A list of what
 * is forbidden always leaks, so this is the short list of what is possible: git reads, which see
 * tracked files only, the where lookup, and filters that get no file name.
 */
const isLookup = (agent, settings = config()) => !!agent && agent === settings.guard.lookupAgent
const NO_LOOKUP = deny('This agent only looks things up. Use: node .ai-kit/where.mjs "<term>", git grep / ls-files / log / show / diff with common options, filters such as "| head -50", and the Read tool for files. Nothing else runs.')
/** Exact options per command: git accepts shortened names, so a list of refused ones never closes. */
const HISTORY = /^-(\d+|n\d*|[pswbiEF]|[MC]\d*|U\d+|[GSL].*)$/
const LOOKUP_GIT = { log: HISTORY, show: HISTORY, diff: HISTORY, grep: /^-([nilchHwEFPGpWveI]+|[ABCm]\d*)$/, 'ls-files': /^-[cst]$/, 'ls-tree': /^-[rtd]+$/, 'rev-parse': /^$/, 'merge-base': /^$/ }
const GIT_LONG = new Set(['', 'oneline', 'stat', 'shortstat', 'numstat', 'name-only', 'name-status', 'patch', 'no-patch', 'merges', 'no-merges', 'first-parent', 'reverse', 'graph', 'all', 'follow', 'cached', 'format', 'pretty', 'date', 'since', 'until', 'author', 'grep', 'diff-filter', 'unified', 'max-count', 'count', 'line-number', 'ignore-case', 'files-with-matches', 'fixed-strings', 'extended-regexp', 'perl-regexp', 'word-regexp', 'function-context', 'show-function', 'heading', 'break', 'and', 'or', 'not', 'no-color', 'short', 'abbrev-ref', 'abbrev-commit', 'show-toplevel'])
export function judgeLookup(line, root = ROOT) {
  const bare = line.replace(/'[^']*'/g, 'q').replace(/"(?:[^"$`\\]|\\[^"$`\\\n])*"/g, 'q').replace(/2>&1|2>\s*\/dev\/null/g, '')
  // Expansions, redirections, assignments and escapes can turn an allowed command into another one.
  if (/[$`<>\\{}()#!]|(^|[\s;&|])\w+=/.test(bare)) return NO_LOOKUP
  // parse() looks through these words; xargs would hand an allowed command paths nobody checked.
  if (bare.split(/[;&|\n]/).some((part) => WRAPPERS.has(part.trim().split(/\s/)[0].split('/').pop()))) return NO_LOOKUP
  for (const words of parse(line)) {
    const [command, ...args] = words
    if (words.runner) return NO_LOOKUP
    if (command === 'echo') continue
    if (command === 'cd' && args.length === 1 && args[0].replace(/\/$/, '') === root) continue
    if (command === 'node' && args[0]?.replace(`${root}/`, '') === '.ai-kit/where.mjs') continue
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
/** Files the lookup agent may open: the project and session logs, never secrets or private files, by real path. */
export function judgeRead(path, { agent = null, root = ROOT, cwd = root, settings = config() } = {}) {
  if (!isLookup(agent, settings)) return null
  const full = realPath(resolve(cwd, (path || '').replace(/^~(?=\/|$)/, homedir())))
  const base = realPath(root)
  // Two spellings of one file differ only in case on macOS and Windows.
  const lower = { ...settings, privatePaths: settings.privatePaths.map((g) => g.toLowerCase()) }
  const inside = full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1).toLowerCase() : null
  if (isPrivate(inside ?? full.toLowerCase(), lower) || (inside !== null && (matches(`${inside}/x`, lower.privatePaths) || /^\.git(\/|$)/.test(inside)))) return deny('Secrets and private files are not part of an investigation.')
  return inside === null && !/^(\/private)?\/tmp\/claude-/.test(full) ? NO_LOOKUP : null
}
/** The path without links. For a file that does not exist: its nearest real folder, so every system answers the same. */
function realPath(path) {
  // The native form also gives the case as it is on the disk: ".AI-KIT" is ".ai-kit" on macOS.
  if (existsSync(path)) return realpathSync.native(path)
  const parent = dirname(path)
  return parent === path ? path : join(realPath(parent), basename(path))
}

export function judgeCommand(line, { agent = null, branch = branchIn, settings = config(), root = ROOT, cwd = root } = {}) {
  if (isLookup(agent, settings)) return judgeLookup(line, root)
  const { mainBranches, safeToDelete: disposable } = settings.guard
  const found = []
  for (const [rules, answer] of [[settings.guard.deny, deny], [settings.guard.ask, ask]]) for (const { pattern, reason } of rules) if (new RegExp(pattern).test(line)) found.push(answer(reason || `Project rule: ${pattern}`))
  const commands = parse(line)
  if (UNSEEN.test(line) && /\b(autopilot|discover|memory|evolve|debt)\b/.test(line)) found.push(deny('What only the owner decides is not run in a way that hides who runs it.'))
  // Text written into a file may name the receipts; a command word or an inline script may not.
  const scripts = [...line.matchAll(/^(.*)<<-?\s*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n\s*\3(?=\n|$)/gm)]
    .filter((m) => /(^|[\s;&|/])(python[\d.]*|node|perl|ruby|bash|sh|zsh)\s/.test(m[1])).map((m) => m[4])
  if (commands.some(touchesReceipts) || scripts.some((body) => RECEIPT_PATH.test(body))) found.push(deny('Receipts are written only by verify.mjs and the auditor hook. Read them with: node .ai-kit/verify.mjs --status'))
  const folders = foldersOf(line, commands, cwd)
  const elsewhere = /\bGIT_(DIR|WORK_TREE)=/.test(line)
  for (const [command, ...args] of commands) {
    const name = command.split('/').pop()
    if (agent === 'auditor') {
      const sub = args[subcommandAt(args)]
      if ((name === 'git' && !AUDITOR_READS.has(sub)) || ['rm', 'mv', 'cp', 'tee', 'touch', 'gh', 'patch', 'ln'].includes(name) || (['sed', 'perl'].includes(name) && args.some((a) => /^-[a-z]*i/.test(a)))) {
        found.push(deny('The auditor reviews and never changes anything.'))
      }
    }
    if (name === 'git') found.push(judgeGit(args, branch, mainBranches, folders, elsewhere))
    if (SHELLS.includes(name) && args.some((a) => /^-\w*c$/.test(a))) for (const dir of folders) found.push(judgeCommand(args[args.findIndex((a) => /^-\w*c$/.test(a)) + 1] ?? '', { agent, branch, settings, root, cwd: dir }))
    if (name === 'eval') for (const dir of folders) found.push(judgeCommand(args.join(' '), { agent, branch, settings, root, cwd: dir }))
    if (name === 'rm' && args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === '--recursive') && args.some((a) => !a.startsWith('-') && !safeToDelete(a, disposable))) found.push(ask('Permanently deletes a folder outside the build and cache folders.'))
    if (name === 'find' && (args.includes('-delete') || args.some((a, i) => /^-(exec|execdir|ok)$/.test(a) && /(^|\/)rm$/.test(args[i + 1] ?? '')))) found.push(ask('Permanently deletes the files it finds.'))
    if (name === 'alembic' && args.includes('downgrade')) found.push(ask('A downgrade can drop columns and their data.'))
    if (['psql', 'sqlite3', 'mysql'].includes(name) && SQL.test(line)) found.push(ask('Destructive SQL.'))
    found.push(judgeStart([command, ...args], settings))
    if (['dropdb', 'pg_restore'].includes(name)) found.push(ask('Replaces or drops a database.'))
    if ((name === 'docker' || name === 'docker-compose') && ((args.includes('down') && args.some((a) => a === '-v' || a === '--volumes')) || (args[0] === 'volume' && ['rm', 'prune'].includes(args[1])) || (args[0] === 'system' && args[1] === 'prune'))) found.push(ask('Deletes stored data volumes.'))
    if (['vercel', 'netlify', 'flyctl', 'kubectl', 'ansible-playbook'].includes(name) || (name === 'npm' && args[0] === 'publish')) found.push(ask('Deploys or publishes outside this machine.'))
    if (['scp', 'rsync', 'sftp'].includes(name) && args.some((a) => /^[^/]+:/.test(a))) found.push(ask('Copies files to another machine.'))
    if (name === 'gh') {
      const [group, action] = ghWords(args)
      if (group === 'pr' && action === 'merge' && agent !== 'auditor') {
        const rest = args.filter((a, i) => i !== args.indexOf('pr') && i !== args.indexOf('merge'))
        found.push(judgeMerge(rest))
      }
      if (group === 'api' && args.some((a) => /pulls\/\d+\/merge|\/merges$|git\/refs|mergePullRequest|mergeBranch|updateRef/.test(a))) found.push(deny('Merge with: gh pr merge'))
      if ((group === 'release' && action !== 'list' && action !== 'view') || (group === 'repo' && ['delete', 'edit', 'archive', 'rename'].includes(action)) || group === 'secret') found.push(ask('Changes the repository on GitHub itself.'))
    }
  }
  return found.find((f) => f?.decision === 'deny') ?? found.find((f) => f) ?? null
}

/** Lines that hide from a script who runs it. */
const UNSEEN = /\bCLAUDECODE\b|\benv\s+(-\w*\s+)*(-i|-|--ignore-environment)(\s|$)/
/** Where the owner gives a yes: that a run may work alone, that an entry is to be built, that instructions change. */
function judgeStart(args, settings) {
  const i = args.findIndex((a) => /(^|\/)(autopilot|discover|memory|evolve|roadmap|exchange|debt)\.mjs$/i.test(a))
  if (i < 0) return null
  const [command, ...rest] = args.slice(i + 1)
  if (/memory\.mjs$/i.test(args[i])) return command === 'forget-all' ? ask('Removes everything that was learned in this clone, for good.') : null
  if (/debt\.mjs$/i.test(args[i])) return command === 'approve' ? ask('Keeps this sentence as your wish and shows it where it applies, from now on or until the day named. All that was said: node .ai-kit/debt.mjs show <id>') : command === 'scope' ? ask('Changes where, or for how long, a wish of yours holds.') : null
  if (/exchange\.mjs$/i.test(args[i])) return command === 'give' ? ask('Writes lessons of this project into a file that is meant to leave it. Word for word what: node .ai-kit/exchange.mjs offer') : command === 'take' ? ask('Takes lessons of another project in, as guesses. Which: node .ai-kit/exchange.mjs weigh <file>') : null
  if (/roadmap\.mjs$/i.test(args[i])) return command === 'agree' ? ask('Changes the objective itself, or how it is judged, or its budget. What exactly, the script says when it is run as "revise" with the same file.') : command === 'stop' ? ask('Ends the present objective before it is reached. Its budget and proof end with it.') : command === 'extend' ? ask('Gives the work on the present objective more tasks, days or failures than were agreed.') : null
  if (/evolve\.mjs$/i.test(args[i])) {
    if (command === 'trial') return ask('Puts learned instructions on trial: runs give them to every other task they fit. Nothing is installed. To read them first: node .ai-kit/evolve.mjs show <id>')
    if (command === 'activate') return ask('Makes learned instructions permanent: a skill or agent file is written, or the wording of a kind of task changes. To see the text and what is known about it: node .ai-kit/evolve.mjs show <id>')
    return command === 'rollback' ? ask('Takes learned instructions back and restores what was there before.') : null
  }
  if (/discover/i.test(args[i])) return command === 'accept' ? ask('Records your yes to this entry: it may then be built, also by a run in the mode assisted.') : command === 'prefer' && rest.includes('high') ? ask('Puts this entry before everything else that is allowed. It permits nothing that is not.') : null
  if (command === 'resume') return ask('Goes on with the paused run, with the limits it was started with.')
  if (command !== 'start') return null
  // Only this form can never change anything, whatever the settings of the checkout say that it runs in.
  if (rest.length >= 2 && rest.some((a, n) => a === '--mode' && rest[n + 1] === 'discovery') && rest.filter((a) => a === '--mode').length === 1) return null
  try {
    const limits = limitsOf(settings.autonomy, options(rest, { flags: START_FLAGS }))
    if (limits.mode !== 'discovery') return ask(`Starts a run that goes from task to task without asking. ${describe(limits)}. It does not push, merge or publish.`)
  } catch { /* the script judges its options itself; the yes is asked for in any case */ }
  return ask('Starts a run with the settings of the checkout it is started in. If those allow it, it goes from task to task without asking. To only look around: start --mode discovery')
}
/**
 * The limits of a run, for the session that works on it. What would be asked is refused instead: nobody may
 * be there to answer, and the run can go on with another task.
 */
export function judgeRun(run, { line = null, path = null, verdict = null, root = ROOT, settings = config() }) {
  if (!run) return verdict
  if (path !== null) {
    // Limits and private paths are written with '/'; Windows answers with '\\'.
    const inside = relative(realPath(root), realPath(resolve(root, path))).split(sep).join('/')
    if (inside.startsWith('..')) return verdict
    if (run.halted) return deny('The owner halted this run. Finish it with: node .ai-kit/autopilot.mjs report')
    if (paused(run)) return deny('The owner paused this run. Stop here; they go on with: node .ai-kit/autopilot.mjs resume')
    const why = barred(inside, run.limits, settings)
    if (!why && overdue(run)) return deny(`${overdue(run)}. Nothing more is built: "done" if the task is finished and committed, otherwise node .ai-kit/autopilot.mjs block ${run.open ?? '<id>'} --why "..."`)
    if (why) return deny(`This run must not change ${inside}: ${why}. If the task cannot do without it: node .ai-kit/autopilot.mjs block ${run.open ?? '<id>'} --why "..."`)
  }
  // Whoever paused is there to be asked.
  if (paused(run) && line !== null && verdict?.decision === 'ask' && /^\s*node \.ai-kit\/autopilot\.mjs resume\s*$/.test(line)) return verdict
  for (const words of line === null ? [] : commandsIn(line)) {
    const why = barredCommand(words, run.limits)
    if (why) return deny(`Not during this run: ${why}. If the task cannot do without it: node .ai-kit/autopilot.mjs block ${run.open ?? '<id>'} --why "..."`)
  }
  return verdict?.decision === 'ask' ? deny(`This needs the owner, and the run works without them: ${verdict.reason} Block the task with that reason and go on, or find a way that does not need it.`) : verdict
}

/** Pure part, so it can be tested without GitHub. */
export function mergeVerdict({ checks, current, audit, settings = config() }) {
  const bad = checks.filter((c) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.state))
  if (!checks.length && settings.guard.requireCi) return deny('No CI checks are recorded for this pull request.')
  if (bad.length) return deny(`CI is not green: ${bad.map((c) => `${c.name} (${c.state || 'pending'})`).join(', ')}`)
  if (needsAudit(current.risk, settings) && !(audit?.id === current.id && audit.verdict === 'APPROVE')) return deny(`Risk is ${current.risk.level} (${current.risk.reasons.join(', ')}): the auditor agent must approve exactly this content (fingerprint ${current.id}) first.`)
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
    const pr = JSON.parse(execFileSync('gh', ['pr', 'view', number, '--json', 'number,headRefOid,baseRefName,statusCheckRollup'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 }))
    git(['fetch', '--quiet', 'origin', pr.baseRefName, `pull/${pr.number}/head`])
    const range = { base: `origin/${pr.baseRefName}`, head: pr.headRefOid }
    const current = snapshot(range)
    current.destructiveMigration = current.files.filter((f) => matches(f.path, config().guard.migrations) && f.status !== 'D')
      .some((f) => /\b(drop_(table|column|constraint)|DROP\s|(drop|remove)(Table|Column)|DELETE\s+FROM|TRUNCATE)/i.test(git(['show', `${range.head}:${f.path}`]).split(/def downgrade/)[0]))
    const checks = pr.statusCheckRollup.map((c) => ({ name: c.name || c.context, state: c.conclusion || c.state || c.status }))
    return mergeVerdict({ checks, current, audit: current.id && readState(`audit-${current.id}`) })
  } catch (error) {
    return deny(`Could not check the pull request, so it stays open: ${String(error.message).split('\n')[0]}`)
  }
}

export function judgeFile(path, { agent = null, settings = config(), root = ROOT } = {}) {
  if (isLookup(agent, settings)) return NO_LOOKUP
  if (agent === 'auditor') return deny('The auditor reviews and never changes anything.')
  if (/\/\.git\//.test(path)) return deny('Files under .git, including the receipts, are not edited by hand.')
  if (isPrivate(relative(root, resolve(root, path)).split(sep).join('/'), settings)) return ask('This file can hold secrets or private data.')
  return null
}

/** The checkout that holds a file: private paths are written from its top folder, not from the main one. */
function checkoutWith(path, cwd) {
  let at = resolve(cwd, path.replace(/^~(?=\/|$)/, homedir()))
  while (!existsSync(at) || !statSync(at).isDirectory()) at = dirname(at)
  return checkoutOf(at)
}

/**
 * Whether the owner typed this in this session: whole sentences, because a part of one can say the opposite. Only messages that Claude Code marks as a person's count, and
 * nothing they pasted into them. That mark is not documented: without it the answer is no, never yes.
 */
export function typed(said, transcript) {
  const flat = (t) => t.toLowerCase().replace(/\s+/g, ' ').trim()
  // A line that ends in a colon belongs to the list below it: "never do these:" turns its meaning around.
  const sentences = (t) => t.replace(/:[ \t]*\n[\s\S]*?(?=\n\s*\n|$(?![\s\S]))/g, (list) => list.replace(/[.!?]?\n+/g, ' ')).split(/[.!?]+(?=\s|$)|\n+/).map(flat).filter(Boolean)
  const words = sentences(said)
  if (words.join(' ').split(' ').length < 3 || !transcript || !existsSync(transcript)) return false
  return readFileSync(transcript, 'utf8').split('\n').some((l) => {
    if (!l.includes('"human"')) return false
    try {
      const r = JSON.parse(l)
      if (r.type !== 'user' || r.isMeta || r.isSidechain || r.origin?.kind !== 'human') return false
      const body = r.message?.content
      const text = typeof body === 'string' ? body : (body ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')
      const all = sentences(text.replace(/<(pasted_content|system-reminder)\b[\s\S]*?<\/\1\b[^>]*>/g, '\n'))
      return words.every((w) => all.includes(w))
    } catch { return false }
  })
}
/** What the owner is being asked about, for the script that does it: it runs only after this question. */
const askedAbout = (line) => commandsIn(line).flatMap((words) => {
  const i = words.findIndex((a) => /(^|\/)(autopilot|discover|memory|evolve|roadmap|exchange|debt)\.mjs$/i.test(a))
  const script = i < 0 ? null : /(\w+)\.mjs$/.exec(words[i])[1].toLowerCase()
  const [command, ...rest] = words.slice(i + 1)
  if (!script || !command) return []
  return script === 'discover' ? rest.filter((a) => !a.startsWith('--')).map((a) => `${script} ${command} ${a}`) : [[script, command, ...(script === 'evolve' || script === 'debt' || (script === 'roadmap' && command === 'agree') || script === 'exchange' ? rest.slice(0, 1) : [])].join(' ')]
})
const CHANGES = /^(add|commit|merge|reset|restore|checkout|rm|mv|revert|rebase|cherry-pick|clean|apply|am|pull)$/
/** A folder of another repository, such as a throwaway one, is nobody's share. */
const isOurs = (dir) => realPath(git(['rev-parse', '--show-toplevel'], { cwd: existsSync(dir) ? dir : ROOT, allowFail: true }).trim() || dir) === realPath(checkoutOf(dir))
/**
 * Work that was shared out: every file has one owner, and an agent stays inside its step. Holds with and without a run.
 * helper: the id Claude Code gives a delegated agent; the session itself has none.
 */
export function judgeShare({ helper = null, line = null, path = null, root = ROOT, cwd = root, run = null, settings = config() }) {
  if (path !== null) {
    const inside = relative(realPath(root), realPath(resolve(root, path))).split(sep).join('/')
    const why = inside.startsWith('..') ? null : barredShare(inside, realPath(root), helper, settings)
    return why ? deny(`Not ${inside}: ${why}.`) : null
  }
  if (!helper) return null
  // Agents begin in the folder of the session, whatever they were told, so both places count: that one and where they go.
  const home = sharing(root)
  let place = cwd
  for (const words of commandsIn(line)) {
    if (words[0] === 'cd') { if (words[1] && existsSync(resolve(place, words[1]))) place = resolve(place, words[1]); continue }
    const isGit = words[0].split('/').pop() === 'git'
    const sub = isGit ? words[1 + subcommandAt(words.slice(1))] : null
    let at = place
    if (isGit) words.slice(1, 1 + subcommandAt(words.slice(1))).forEach((w, i, all) => { if (all[i - 1] === '-C' && existsSync(resolve(at, w))) at = resolve(at, w) })
    const there = sharing(checkoutOf(at))
    if (!run && !home && !there) continue
    const why = barredHelper(words, run?.limits ?? { ...settings.autonomy, mode: 'autonomous' })
      ?? (sub === 'rebase' && there === 'team' ? 'the result is joined for you, stay on the commit you began with' : null)
      ?? (sub === 'stash' ? 'the stash is shared by all checkouts: commit instead' : null)
      ?? (CHANGES.test(sub ?? '') && there === 'main' && isOurs(at) ? 'an agent commits in the checkout it was given, not here' : null)
    if (why) return deny(`Not for a delegated agent: ${why}.`)
  }
  return null
}
function main(input) {
  const agent = input.agent_type || null
  const helper = input.agent_id || null
  if (['Agent', 'Task'].includes(input.tool_name)) {
    const here = checkoutOf(input.cwd)
    const why = barredAgent(input.tool_input ?? {}, { agent: helper, run: runOf(input.session_id, here), root: here })
    if (why) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `No agent: ${why}.` } }))
    return
  }
  // No input at all is an error and blocks, except for reading, which only the lookup agent is limited in.
  const given = input.tool_input ?? (['Read', 'Grep', 'Glob'].includes(input.tool_name) ? {} : null)
  const path = given.file_path || given.notebook_path || ''
  const cwd = input.cwd || ROOT
  const here = checkoutOf(input.cwd)
  const bash = ['Bash', 'Monitor'].includes(input.tool_name)
  const general = bash ? judgeCommand(given.command || '', { agent, root: here, cwd })
    : input.tool_name === 'Read' ? judgeRead(path, { agent, cwd, root: checkoutWith(path, cwd) })
    // Their patterns override .gitignore, so a search could end in a private folder.
    : ['Grep', 'Glob'].includes(input.tool_name) ? (isLookup(agent) ? NO_LOOKUP : null)
    : judgeFile(resolve(cwd, path), { agent, root: checkoutWith(path, cwd) })
  const edits = !bash && !['Read', 'Grep', 'Glob'].includes(input.tool_name)
  const run = bash || edits ? runOf(input.session_id, here) : null
  const shared = bash || edits ? judgeShare({ helper, run, ...(bash ? { line: given.command || '', root: here, cwd } : { path: resolve(cwd, path), root: checkoutWith(path, cwd) }) }) : null
  const verdict = shared ?? (bash || edits ? judgeRun(run, { verdict: general, ...(bash ? { line: given.command || '' } : { path: resolve(cwd, path), root: checkoutWith(path, cwd) }) }) : general)
  // Whoever works with the run is the one its limits and its continuation apply to.
  if (bash && verdict?.decision !== 'deny') {
    const asked = commandsIn(given.command || '').flatMap((w) => w.filter((a, n) => RUN_COMMANDS.includes(a) && /(^|\/)autopilot\.mjs$/i.test(w[n - 1] ?? '')))
    const works = asked.some((a) => a !== 'start')
    // A start makes nobody a member: the owner may refuse it, and it hands out no task. So both in one command
    // would give out a task before anybody could be told apart.
    if (works && asked.includes('start')) { console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Start the run in a command of its own, then "next".' } })); return }
    if (works && load('autopilot', null, here)) joinRun(input.session_id, input.transcript_path, here)
  }
  // A question holds for the command it was asked about. Whatever comes next ends it, or a no would stay open.
  if (bash || edits) { const about = bash && verdict?.decision === 'ask' ? askedAbout(given.command || '') : []; if (about.length || load('asked', [], here).length) save('asked', about, here) }
  // memory.mjs cannot see the conversation. It gets a digest of words that were really said, and nothing else of it.
  if (bash && /memory\.mjs/.test(given.command || '')) for (const words of commandsIn(given.command)) {
    const said = words.some((w) => /(^|\/)memory\.mjs$/.test(w)) && words.includes('feedback') ? words[words.indexOf('--said') + 1] : null
    if (said && typed(said, input.transcript_path)) save('heard', [...load('heard', [], here), shortId(said)].slice(-50), here)
  }
  if (run && verdict?.decision !== 'deny') step(here)
  if (verdict) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason } }))
}
if (isMain(import.meta.url)) {
  // Only exit code 2 blocks the call, so any error in the guard ends there.
  let input = {}
  try { input = JSON.parse(readFileSync(0, 'utf8')); main(input) } catch (error) {
    // A broken configuration must stay repairable, or nothing could be edited again.
    const path = input.tool_input?.file_path
    if (['Edit', 'Write', 'Read'].includes(input.tool_name) && path && resolve(ROOT, path) === join(ROOT, CONFIG_PATH)) process.exit(0)
    console.error(`The command guard failed, so the call is blocked: ${error.message}`); process.exit(2)
  }
}
