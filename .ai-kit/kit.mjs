#!/usr/bin/env node
// The kit about itself in this project: does it work here, what can it do, and which setting do the records speak for.
// Reads only. A setting is changed by the owner, in .ai-kit/config.json.
//   node .ai-kit/kit.mjs            what is broken or missing, each with the way to repair it
//   node .ai-kit/kit.mjs can        what you can ask for, and what of it is installed
//   node .ai-kit/kit.mjs advise     settings that the records of this project speak for, with the numbers
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { CONFIG_PATH, DEFAULTS, ROOT, config, git, isMain, merge } from './lib.mjs'
import { browser } from './browser.mjs'
import { checkCost } from './efficiency.mjs'
import { FACE, cli, daysSince, load, readLog } from './state.mjs'

const read = (path, cwd) => (existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), 'utf8') : null)
const parse = (text) => { try { return JSON.parse(text) } catch { return null } }
const manifestOf = (cwd) => parse(read('.ai-kit/manifest.json', cwd))
const onPath = (name) => (process.env.PATH ?? '').split(delimiter).some((d) => { try { accessSync(join(d, name), constants.X_OK); return true } catch { return false } })

/** Which hook script serves which component, and at which moment. The installer writes them; this only looks. */
const HOOKS = { guard: [['PreToolUse', 'guard.mjs']], session: [['SessionStart', 'session.mjs'], ['Stop', 'session.mjs']], auditor: [['SubagentStop', 'session.mjs']] }

/** What each entry is for, in the words of somebody who does not know the scripts. part: null is always there. */
export const CAN = [
  ['See what is open and what comes next', 'node .ai-kit/flow.mjs', null, 'flow.mjs'],
  ['Say in your own words what you want, also short: "go on", "make it faster"', 'node .ai-kit/intent.mjs "<your words>"', null, 'intent.mjs'],
  ['See everything on a page in the browser', '/dashboard', 'dashboard', 'dashboard'],
  ['Find what is worth building, improving or removing', '"what should we improve?"', 'intelligence', 'improve-codebase'],
  ['Design or improve a screen, and look at it', '"improve this page"', 'intelligence', 'design-interface'],
  ['Decide on an architecture or another choice that is expensive to change', '/weigh-options <question>', 'intelligence', 'weigh-options'],
  ['Find the cause of something puzzling', '/hard-question <what you see>', 'intelligence', 'hard-question'],
  ['Plan a goal, also one over several weeks', '/plan-work <goal>', 'intelligence', 'plan-work'],
  ['Make something faster, smaller or better, measured', '/optimize <what>', 'intelligence', 'optimize'],
  ['Let it improve the project by itself', '/improve 3h', 'intelligence', 'improve'],
  ['Ask how the code works, without filling the session', '/investigate <question>', 'skills', 'investigate'],
  ['Finish a piece of work: checks, documents, review, pull request', '/finish-batch', 'skills', 'finish-batch'],
  ['Do several things at the same time', '/parallel-work', 'trial', 'parallel-work'],
  ['See or correct what it learned here', 'node .ai-kit/memory.mjs list', null, 'memory.mjs'],
  ['Know how good tests, documents and review are', 'node .ai-kit/evaluate.mjs', null, 'evaluate.mjs'],
  ['See what time and reading were spent on', 'node .ai-kit/efficiency.mjs', null, 'efficiency.mjs'],
  ['Improve a skill or the way of working', '/evolve-skills', 'intelligence', 'evolve-skills'],
]
export const present = ([, , , what], cwd = ROOT) => existsSync(join(cwd, what.endsWith('.mjs') ? `.ai-kit/${what}` : `.claude/skills/${what}/SKILL.md`))

/** All that is wrong with the settings, not only the first: each unknown one with the nearest that exists. */
export function badSettings(own, defaults = DEFAULTS, path = '') {
  const letters = (a, b) => { const row = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { let last = row[0]; row[0] = i; for (let j = 1; j <= b.length; j++) { const up = row[j]; row[j] = Math.min(up + 1, row[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1)); last = up } } return row[b.length] }
  return Object.entries(own ?? {}).flatMap(([key, value]) => {
    const name = path ? `${path}.${key}` : key
    if (key.startsWith('$') && !(key in defaults)) return []
    if (!(key in defaults)) { const near = Object.keys(defaults).map((k) => [letters(key.toLowerCase(), k.toLowerCase()), k]).sort((a, b) => a[0] - b[0])[0]; return [`"${name}" is no setting${near && near[0] <= 3 ? `; meant "${path ? `${path}.` : ''}${near[1]}"?` : ''}`] }
    try { merge({ [key]: defaults[key] }, { [key]: defaults[key] && typeof defaults[key] === 'object' && !Array.isArray(defaults[key]) && value && typeof value === 'object' && !Array.isArray(value) ? {} : value }) } catch { return [`"${name}" has the wrong type`] }
    return defaults[key] && typeof defaults[key] === 'object' && !Array.isArray(defaults[key]) ? badSettings(value, defaults[key], name) : []
  })
}
/** Why this command cannot run here, as far as that can be seen without running it. */
export function unrunnable(run, cwd = ROOT, folder = '') {
  // Only what is certain: quotes, variables and joined commands are for the shell to understand.
  if (/[;&|$`"'(){}<>\\~*]/.test(String(run ?? ''))) return null
  const words = String(run ?? '').trim().split(/\s+/)
  while (/^\w+=/.test(words[0] ?? '')) words.shift()
  const [first, second, third] = words
  if (!first) return 'is empty'
  const at = join(cwd, folder)
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(first) && words.some((w) => w.startsWith('-'))) return onPath(first) ? null : `${first} is not installed`
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(first) && !(first === 'bun' && second === 'test') && (second === 'run' || second === 'test')) { const pkg = parse(read(join(folder, 'package.json'), cwd)); const script = second === 'run' ? third : 'test'; if (!pkg?.scripts?.[script] && !(second === 'run' && ['yarn', 'bun'].includes(first))) return `package.json has no script "${script}"` }
  if (first.includes('/')) return existsSync(first.startsWith('/') ? first : join(at, first)) ? null : `${first} does not exist`
  if (/^[\w.-]+$/.test(first) && !['cd', 'test', 'true', 'false', '[', 'export', 'set', 'if', 'for', 'source', '.', ':', 'eval', 'exec', 'command', 'type', 'echo', 'ulimit', 'umask'].includes(first) && !onPath(first)) return `${first} is not installed`
  if (first === 'node' && /\.[cm]?js$/.test(second ?? '') && !existsSync(join(at, second))) return `${second} does not exist`
  return null
}

/** @returns [{bad: true|false, what, fix}] bad: something does not work. Otherwise only worth knowing. */
export function diagnose(cwd = ROOT) {
  const out = []
  const add = (bad, what, fix = '') => out.push({ bad, what, fix })
  if (Number(process.versions.node.split('.')[0]) < 20) add(true, `Node ${process.versions.node}`, 'version 20 or newer')
  const [major, minor] = (/(\d+)\.(\d+)/.exec(git(['--version'], { cwd })) ?? []).slice(1).map(Number)
  if (major < 2 || (major === 2 && minor < 38)) add(false, `git ${major}.${minor}: merge conflicts between worktrees are not seen beforehand`, 'git 2.38 or newer')
  if (git(['config', '--get', 'core.autocrlf'], { cwd, allowFail: true }).trim() === 'true') add(false, 'core.autocrlf is on: an update takes other line endings for your changes', 'a .gitattributes with ".ai-kit/** text eol=lf"')
  const m = manifestOf(cwd)
  if (!m?.files) add(true, '.ai-kit/manifest.json is missing or damaged, so an update cannot tell your files from the kit\'s', 'restore it from git, or install again')
  else {
    const files = Object.entries(m.files)
    const gone = files.filter(([p]) => read(p, cwd) === null).map(([p]) => p)
    const changed = files.filter(([p, id]) => read(p, cwd) !== null && createHash('sha256').update(read(p, cwd)).digest('hex') !== id).map(([p]) => p)
    if (gone.length) add(true, `missing: ${gone.slice(0, 6).join(', ')}${gone.length > 6 ? ` and ${gone.length - 6} more` : ''}`, 'update puts them back')
    if (changed.length) add(false, `changed here: ${changed.slice(0, 6).join(', ')}${changed.length > 6 ? ` and ${changed.length - 6} more` : ''}`, 'yours to keep; an update stops there only when the kit changed it too')
    const text = read('.claude/settings.json', cwd)
    const settings = text === null ? {} : parse(text)
    if (!settings) add(true, '.claude/settings.json is not valid JSON, so no hook runs', 'repair it')
    else for (const [part, hooks] of Object.entries(HOOKS)) if (m.components.includes(part)) for (const [event, script] of hooks) if (!(settings.hooks?.[event] ?? []).some((e) => e.hooks?.some((h) => [h.command, ...(h.args ?? [])].some((a) => String(a).includes(`/.ai-kit/hooks/${script}`))))) add(true, `${part} is installed, but no ${event} hook starts it`, 'install again; it adds only what is missing')
    if (settings?.disableAllHooks) add(true, 'disableAllHooks is set: nothing is guarded', 'yours to decide, in .claude/settings.json')
    if (m.components.includes('claude-md') && !/ai-kit:start[\s\S]*ai-kit:end/.test(read('CLAUDE.md', cwd) ?? '')) add(true, 'CLAUDE.md has no complete block of the kit', 'install again')
    if (m.components.includes('git-hooks') && git(['config', '--get', 'core.hooksPath'], { cwd, allowFail: true }).trim() !== '.ai-kit/githooks') add(false, 'the git hooks are not active in this clone', 'git config core.hooksPath .ai-kit/githooks')
    const hidden = ['.ai-kit/lib.mjs', '.claude/settings.json'].filter((p) => git(['check-ignore', p], { cwd, allowFail: true }).trim())
    if (hidden.length) add(false, `.gitignore hides ${hidden.join(', ')}`, 'other clones do not get it')
  }
  const own = read(CONFIG_PATH, cwd)
  const mine = own === null ? {} : parse(own)
  if (!mine) { add(true, `${CONFIG_PATH} is not valid JSON, so every script stops`, 'repair it'); return out }
  const wrong = badSettings(mine)
  for (const w of wrong) add(true, `${CONFIG_PATH}: ${w}`, 'all settings: .ai-kit/README.md')
  if (wrong.length) return out
  const c = merge(DEFAULTS, mine)
  if (!git(['rev-parse', '--verify', '--quiet', `${c.base}^{commit}`], { cwd, allowFail: true }).trim()) add(true, `"base" is ${c.base}, which does not exist here`, 'fetch it, or name the branch that changes are merged into')
  if (!c.checks.length) add(true, 'no check is configured, so nothing can count as verified', '"checks" in the configuration: the commands for tests, types and build')
  for (const x of c.checks) { const why = unrunnable(x.run, cwd, x.cwd); if (why) add(true, `the check "${x.name}" cannot run: ${why}`, `"checks" in ${CONFIG_PATH}, or install it`) }
  if (!onPath('gh')) add(false, 'gh is not installed: the check before a merge of a pull request cannot run', 'https://cli.github.com')
  if (m?.components?.includes('intelligence') && git(['ls-files'], { cwd }).split('\n').some((p) => FACE.test(p)) && !browser(c.interface.browser)) add(false, 'there is an interface and no Chrome or Chromium: nobody can look at it', '"interface.browser", or install one')
  return out
}

/** Settings the records speak for: [{setting, now, to, why}]. Few records, no advice. */
export function advise(cwd = ROOT, c = config()) {
  const out = []
  const add = (setting, now, to, why) => out.push({ setting, now, to, why })
  const m = manifestOf(cwd)
  const cost = checkCost(readLog('runs', cwd), { parallel: c.verify.parallel })
  if (c.verify.parallel === 1 && cost.runs >= 5 && cost.apart > 300 && c.checks.length > 1) add('verify.parallel', 1, 2, `${cost.runs} runs waited ${Math.round(cost.apart / 60)} minutes for checks that could stand side by side. "alone": true for those that share a port, a database or files`)
  const late = cost.list.filter((x) => x.fails >= 2 && x.before > 60).sort((a, b) => b.before - a.before)[0]
  if (late) add('checks', 'the present order', `"${late.name}" first`, `it failed ${late.fails} times after ${Math.round(late.before / 60)} minutes of others`)
  const last = [...new Map(readLog('attempts', cwd).map((a) => [a.id, a])).values()].filter((a) => ['done', 'blocked'].includes(a.state))
  const runs = last.filter((a) => a.by !== 'session')
  const stuck = runs.filter((a) => a.state === 'blocked').length
  if (c.autonomy.mode !== 'discovery' && runs.length >= 6 && stuck > runs.length / 2 && c.autonomy.maxEffort > 1) add('autonomy.maxEffort', c.autonomy.maxEffort, c.autonomy.maxEffort - 1, `${stuck} of ${runs.length} tasks of its runs were given up: smaller ones first`)
  const yes = Object.values(load('opportunities', {}, cwd).decisions ?? {}).filter((d) => d.agreed)
  if (c.autonomy.mode === 'discovery' && yes.length >= 5 && !last.some((a) => a.state === 'blocked')) add('autonomy.mode', 'discovery', 'assisted', `you agreed to ${yes.length} entries and none was given up. "assisted" works on what you accepted, and on nothing else`)
  const since = git(['log', '--diff-filter=A', '--format=%cs', '--', '.ai-kit/manifest.json'], { cwd, allowFail: true }).trim().split('\n').at(-1)
  if (m?.components?.includes('intelligence') && since && daysSince(since) >= 30 && !last.length && !load('reading', null, cwd)) add('components', 'with intelligence', '--without intelligence', `installed since ${since} and never used: its skills are announced in every session`)
  return out
}

export function main(argv, cwd = ROOT) {
  const [command] = argv
  const m = manifestOf(cwd)
  if (!command) {
    const all = diagnose(cwd)
    const line = (x) => `${x.bad ? 'BROKEN ' : 'note   '} ${x.what}${x.fix ? `\n        ${x.fix}` : ''}`
    const bad = all.filter((x) => x.bad)
    return { text: [`ai-kit ${m?.version ?? '?'}: ${m?.components?.join(', ') ?? 'unknown components'}`, ...bad.map(line), ...all.filter((x) => !x.bad).map(line), bad.length ? '' : 'Everything that can be seen from here works. That the hooks really run, only a new session shows: ask it to run "git push --force --dry-run", which sends nothing, and see it refused.'].filter(Boolean).join('\n'), code: bad.length ? 1 : 0 }
  }
  if (command === 'can') {
    const [here, not] = [CAN.filter((x) => present(x, cwd)), CAN.filter((x) => !present(x, cwd))]
    return [...here.map(([what, how]) => `${what}\n    ${how}`), ...(not.length ? [`\nNot installed (--with ${[...new Set(not.map((x) => x[2]).filter(Boolean))].join(',')}):`, ...not.map(([what]) => `  ${what}`)] : []), '\nIn your own words is enough. A larger task takes one way by itself: node .ai-kit/flow.mjs begin "<the task>"'].join('\n')
  }
  if (command === 'advise') {
    const all = advise(cwd)
    return all.length ? `${all.map((x) => `${x.setting}: ${x.now} -> ${x.to}\n    ${x.why}`).join('\n')}\nNothing was changed. The owner does that in ${CONFIG_PATH}.` : 'The records speak for no other setting, or there are too few.'
  }
  throw new Error('commands: (none), can, advise')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
