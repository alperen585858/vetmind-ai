#!/usr/bin/env node
// Where the time and the reading go, and what of it bought nothing. Counts what was recorded anyway, changes nothing and
// weakens no check: what it proposes is an order, a setting or a habit, never leaving a check out.
//   node .ai-kit/efficiency.mjs                    checks, tasks and agents of the last weeks
//   node .ai-kit/efficiency.mjs sessions [--days 14] [--json]   what the sessions of this project did, from the records Claude
//                                                  Code keeps on this machine. Numbers, file names and first words of
//                                                  commands are shown; nothing is stored, no text of a conversation is printed
//   node .ai-kit/efficiency.mjs stalled            begun and left: work, plans, loops, decisions, branches
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { ROOT, config, git, isMain } from './lib.mjs'
import { wordsOf } from './memory.mjs'
import { cli, daysSince, learningDir, load, options, readLog, shortId } from './state.mjs'

const minutes = (ms) => { const m = Math.round(ms / 60_000); return m >= 90 ? `${Math.round(m / 6) / 10} h` : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${m} min` }
const percent = (n) => `${Math.round(100 * n)}%`
const sum = (list) => list.reduce((a, b) => a + b, 0)
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0

/** What the runs of verify.mjs cost. seconds are those of the steps that really ran. */
export function checkCost(runs, { parallel = 1 } = {}) {
  const steps = new Map()
  let ran = 0; let saved = 0; let late = 0; let apart = 0
  for (const r of runs) {
    const real = (r.steps ?? []).filter((s) => !s.reused)
    ran += sum(real.map((s) => s.seconds)); saved += sum((r.steps ?? []).filter((s) => s.reused).map((s) => s.reused))
    for (const [i, s] of real.entries()) {
      const x = steps.get(s.name) ?? steps.set(s.name, { name: s.name, runs: 0, fails: 0, seconds: [], before: 0 }).get(s.name)
      x.runs++; x.seconds.push(s.seconds)
      // Everything that passed first was waited for before the failure was seen.
      if (!s.ok) { x.fails++; const b = sum(real.slice(0, i).map((y) => y.seconds)); x.before += b; late += b }
    }
    if (!r.failed && real.length > 1) apart += sum(real.map((s) => s.seconds)) - Math.max(...real.map((s) => s.seconds))
  }
  const list = [...steps.values()].map((x) => ({ name: x.name, runs: x.runs, fails: x.fails, seconds: middle(x.seconds), total: Math.round(sum(x.seconds)), before: Math.round(x.before) })).sort((a, b) => b.total - a.total)
  const advice = []
  const first = list.filter((x) => x.fails >= 2 && x.before > 60).sort((a, b) => b.before - a.before)[0]
  if (first) advice.push(`"${first.name}" failed ${first.fails} times after ${minutes(first.before * 1000)} of other checks: put it further up in "checks"`)
  if (parallel === 1 && apart > 300) advice.push(`the checks ran one after the other; side by side up to ${minutes(apart * 1000)} less. "verify.parallel": 2 or more, with "alone": true for those that share a port, a database or files`)
  return { runs: runs.length, ran: Math.round(ran), saved: Math.round(saved), late: Math.round(late), apart: Math.round(apart), list, advice }
}

/** Work that was begun and that nothing has touched for days. */
export function stalled(cwd = ROOT, now = Date.now(), days = 2) {
  const out = []
  const dir = learningDir(cwd)
  const old = (at) => (now - at) / 86_400_000
  const here = new Set(git(['branch', '--format=%(refname:short)'], { cwd, allowFail: true }).split('\n').filter(Boolean).map((b) => b.replace(/[^\w-]+/g, '-').slice(0, 80)))
  for (const [folder, what, name, next] of [['work', 'work', (x) => x.title, 'flow.mjs drop --why, or go on'], ['plans', 'plan', (x) => x.goal, 'plan.mjs next'], ['loops', 'improvement loop', (x) => x.goal, 'loop.mjs end']]) {
    if (!existsSync(join(dir, folder))) continue
    for (const f of readdirSync(join(dir, folder)).filter((x) => x.endsWith('.json'))) {
      const x = load(`${folder}/${f.slice(0, -5)}`, null, cwd)
      const age = old(statSync(join(dir, folder, f)).mtimeMs)
      if (!x || !name(x) || age < days) continue
      out.push({ what, name: name(x), days: Math.floor(age), branch: f.slice(0, -5), next: here.has(f.slice(0, -5)) ? next : 'its branch is gone: nothing goes on there' })
    }
  }
  const run = load('autopilot', null, cwd)
  if (run && existsSync(join(dir, 'autopilot.json')) && old(statSync(join(dir, 'autopilot.json')).mtimeMs) >= Math.min(days, 1)) out.push({ what: 'run of autopilot', name: run.goal ?? run.limits.mode, days: Math.floor(old(statSync(join(dir, 'autopilot.json')).mtimeMs)), branch: run.branch, next: 'autopilot.mjs report' })
  return out.sort((a, b) => b.days - a.days)
}

/** Where Claude Code keeps the sessions of a folder. */
export const sessionsDir = (cwd = ROOT) => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((x) => x.text ?? '').join('\n') : '')
/** The program, and the script or subcommand it was given. Never more: what follows can be a password or somebody's words. */
export function programOf(command) {
  let line = command.trim().replace(/^cd [^;&\n]+(;|&&|\n)\s*/, '')
  for (let set; (set = /^\w+=("[^"$`]*"|'[^']*'|[^\s"'$`(;&|\\]*)\s+/.exec(line));) line = line.slice(set[0].length)
  // A value that is not understood may go on in the next words.
  if (/^\w+=/.test(line)) return '(shell)'
  const words = line.split('\n')[0].split(/\s+/)
  const first = /^[\w./+-]+$/.test(words[0] ?? '') ? words[0].split('/').pop() : '(shell)'
  const rest = words.slice(1)
  if (/^(git|gh|npm|npx|pnpm|yarn|bun|cargo|go|docker|make|dotnet|mvn|gradle|kubectl)$/.test(first)) { const n = rest[0] === 'run' ? 2 : 1; const sub = rest.slice(0, n); return [first, ...(sub.every((w) => /^[a-z][\w:.-]{0,30}$/.test(w)) ? sub : [])].join(' ') }
  if (/^(node|python\d?(\.\d+)?|ruby|php|deno|bash|sh|zsh)$/.test(first)) { const script = rest.find((w) => !w.startsWith('-')); return [first, ...(script && /^[\w./-]+\.\w{1,4}$/.test(script) ? [script] : [])].join(' ').slice(0, 60) }
  return first
}
const POLL = /\bsleep \d{2,}|\bgh (run (watch|view|list)|pr (checks|view|status))\b/
/**
 * One session. events: the lines of its record, in order. Time is split into the person (until they wrote), tools
 * (overlapping ones once) and the model (the rest). A gap of more than ten minutes without a tool is nobody's work.
 */
export function session(events, root = ROOT) {
  const out = { wall: 0, person: 0, tools: 0, model: 0, idle: 0, calls: 0, failed: 0, read: 0, again: { times: 0, chars: 0, files: {} }, repeated: { times: 0, commands: {} }, polls: 0, large: [], slow: [], agents: 0, twin: 0, summaries: 0, output: 0, input: 0 }
  const open = new Map()
  let seen = new Map()
  const prompts = []
  const usage = new Map()
  const spans = []
  let last = null
  const start = Date.parse(events.find((e) => e.timestamp)?.timestamp)
  for (const e of events) {
    const at = Date.parse(e.timestamp)
    if (e.type === 'system' && e.subtype === 'compact_boundary') { out.summaries++; seen = new Map() }
    if (!['user', 'assistant'].includes(e.type) || !at || !e.message) continue
    const content = Array.isArray(e.message.content) ? e.message.content : []
    const results = content.filter((x) => x.type === 'tool_result')
    if (last !== null && at > last) {
      const gap = at - last
      if (e.type === 'user' && !results.length) out.person += gap
      else if (!results.length && gap > 600_000) out.idle += gap
    }
    last = Math.max(last ?? at, at)
    if (e.type === 'assistant' && e.message.usage) usage.set(e.message.id, e.message.usage)
    for (const x of content.filter((y) => y.type === 'tool_use')) {
      out.calls++
      open.set(x.id, { at, name: x.name, input: x.input ?? {} })
      if (['Agent', 'Task'].includes(x.name)) {
        out.agents++
        const words = wordsOf(String(x.input?.prompt ?? ''))
        if (prompts.some((p) => { const both = [...words].filter((w) => p.has(w)).length; return words.size > 8 && both / Math.max(p.size, words.size) >= 0.8 })) out.twin++
        prompts.push(words)
      }
    }
    for (const x of results) {
      const call = open.get(x.tool_use_id)
      if (!call) continue
      open.delete(x.tool_use_id)
      spans.push([call.at, at])
      const text = textOf(x.content)
      out.read += text.length
      if (x.is_error) out.failed++
      const command = call.name === 'Bash' ? String(call.input.command ?? '') : ''
      const label = call.name === 'Read' ? relative(root, String(call.input.file_path ?? '')) : command ? programOf(command) : call.name
      if (POLL.test(command)) out.polls++
      if (text.length > 20_000) out.large.push([text.length, label])
      if (at - call.at > 120_000 && command) out.slow.push([at - call.at, label])
      if (text.length < 400 || x.is_error) continue
      // The same answer to the same question, within what the session could still see.
      const key = shortId(`${call.name}\0${JSON.stringify(call.input)}\0${text}`)
      if (seen.has(key)) {
        if (call.name === 'Read') { out.again.times++; out.again.chars += text.length; out.again.files[label] = (out.again.files[label] ?? 0) + 1 } else if (command) { out.repeated.times++; out.repeated.commands[label] = (out.repeated.commands[label] ?? 0) + 1 }
      } else seen.set(key, true)
    }
  }
  let end = 0
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) { out.tools += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b) }
  out.wall = last === null ? 0 : last - start
  out.model = Math.max(0, out.wall - out.person - out.tools - out.idle)
  for (const u of usage.values()) { out.output += u.output_tokens ?? 0; out.input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) }
  return out
}
const lines = (path) => readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : [] } catch { return [] } })
/** All sessions of the last days, added up. */
export function sessions(cwd = ROOT, days = 14, dir = sessionsDir(cwd), now = Date.now()) {
  if (!existsSync(dir)) return null
  const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f)).filter((f) => daysSince(statSync(f).mtime.toISOString(), now) <= days && statSync(f).size < 200e6)
  const list = files.map((f) => {
    const s = session(lines(f), cwd)
    const inner = join(dir, basename(f, '.jsonl'), 'subagents')
    s.agentTokens = !existsSync(inner) ? 0 : sum(readdirSync(inner).filter((x) => x.endsWith('.jsonl')).map((x) => session(lines(join(inner, x)), cwd).output))
    return s
  }).filter((s) => s.calls)
  if (!list.length) return null
  const add = (k) => sum(list.map((s) => s[k]))
  const join2 = (pick) => list.reduce((n, s) => { for (const [k, v] of Object.entries(pick(s))) n[k] = (n[k] ?? 0) + v; return n }, {})
  const kept = {}
  for (const s of list) for (const h of habitsOf(s)) kept[h.key] = { sessions: (kept[h.key]?.sessions ?? 0) + 1, of: list.length, text: h.text }
  return {
    sessions: list.length, habits: kept, ...Object.fromEntries(['wall', 'person', 'tools', 'model', 'idle', 'calls', 'failed', 'read', 'polls', 'agents', 'twin', 'summaries', 'output', 'input', 'agentTokens'].map((k) => [k, add(k)])),
    again: { times: sum(list.map((s) => s.again.times)), chars: sum(list.map((s) => s.again.chars)), files: join2((s) => s.again.files) },
    repeated: { times: sum(list.map((s) => s.repeated.times)), commands: join2((s) => s.repeated.commands) },
    large: list.flatMap((s) => s.large).sort((a, b) => b[0] - a[0]), slow: list.flatMap((s) => s.slow).sort((a, b) => b[0] - a[0]),
  }
}
const most = (counts, n = 3) => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} (${v})`).join(', ')
/** What to do about it, heaviest first, each with the part of the kit that already does it. */
export const habits = (s) => habitsOf(s).map((h) => h.text)
function habitsOf(s) {
  const out = []
  const add = (weight, key, text) => out.push([weight, key, text])
  const big = sum(s.large.map(([n]) => n))
  if (big / s.read > 0.15 && s.large.length > 2) add(big / s.read, 'large answers', `${s.large.length} answers of more than 20,000 characters are ${percent(big / s.read)} of everything read: ${s.large.slice(0, 3).map(([, l]) => l).join(', ')}. Outline first with where.mjs, long commands with run.mjs`)
  if (s.again.times > 2 && s.again.chars / s.read > 0.03) add(s.again.chars / s.read, 'read again', `${s.again.times} files were read again unchanged, ${percent(s.again.chars / s.read)} of the reading: ${most(s.again.files)}`)
  if (s.repeated.times > 4) add(0.05 * s.repeated.times / 5, 'run again', `${s.repeated.times} commands were run again and gave the same answer: ${most(s.repeated.commands)}`)
  if (s.polls > 4) add(0.1, 'polling', `${s.polls} times somebody looked whether something was finished. In the background it reports by itself`)
  if (s.failed / s.calls > 0.12) add(s.failed / s.calls, 'failed calls', `${percent(s.failed / s.calls)} of the calls failed: a rule in CLAUDE.md or an allowed command may be missing`)
  if (s.twin) add(Math.min(0.3, 0.05 * s.twin), 'twin agents', `${s.twin} agents were asked nearly what another one had been asked. Right for an experiment or for independent opinions; otherwise keep answers with context.mjs keep`)
  if (s.slow.length > 2 && sum(s.slow.map(([ms]) => ms)) > 0.2 * s.tools) add(0.15, 'waiting', `${s.slow.length} commands of more than two minutes were waited for: ${s.slow.slice(0, 2).map(([ms, l]) => `${l} (${minutes(ms)})`).join(', ')}. In the background other work can go on`)
  return out.sort((a, b) => b[0] - a[0]).map(([, key, text]) => ({ key, text }))
}
function sessionsText(s, days) {
  const active = s.wall - s.person - s.idle
  return [
    `${s.sessions} session(s) in ${days} days: ${minutes(s.wall)} from first to last line, ${minutes(active)} of work (model ${minutes(s.model)}, tools ${minutes(s.tools)}); the rest was waiting for somebody`,
    `${s.calls} calls, ${s.failed} failed; ${Math.round(s.read / 1000)}k characters read; ${Math.round(s.output / 1000)}k tokens written${s.agents ? `, and ${Math.round(s.agentTokens / 1000)}k by ${s.agents} agents` : ''}; summarised ${s.summaries} times`,
    ...habits(s).map((h) => `- ${h}`),
    'A share says where to look. Reading twice can be right, and a long check that finds something is worth its time.',
  ].join('\n')
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(command?.startsWith('--') ? argv : rest)
  const days = Number(o.days ?? 14)
  if (!(days >= 1 && days <= 365)) throw new Error('--days: 1 to 365')
  if (command === 'sessions') {
    const s = sessions(cwd, days)
    if (!s) return `no sessions of this folder were found in ${sessionsDir(cwd)}`
    return o.json ? JSON.stringify(s, null, 1) : sessionsText(s, days)
  }
  if (command === 'stalled') return stalled(cwd).map((x) => `${x.what}, ${x.days} days untouched, on ${x.branch}: ${x.name}\n  ${x.next}`).join('\n') || 'nothing was begun and left'
  if (command && !command.startsWith('--')) throw new Error('commands: (none), sessions, stalled')
  const recent = (list) => list.filter((x) => daysSince(x.at) <= days)
  const k = checkCost(recent(readLog('runs', cwd)), { parallel: c.verify.parallel })
  const tasks = recent(readLog('attempts', cwd))
  const done = tasks.filter((t) => t.state === 'done')
  const pieces = recent(readLog('pieces', cwd)).filter((p) => p.minutes)
  const left = stalled(cwd)
  return [
    k.runs ? `checks: ${k.runs} runs, ${minutes(k.ran * 1000)}${k.saved ? `; ${minutes(k.saved * 1000)} not spent again on identical content` : ''}${k.late ? `; ${minutes(k.late * 1000)} passed before a failure was seen` : ''}` : 'checks: none in this time',
    ...k.list.slice(0, 4).map((x) => `  ${x.name}: ${x.seconds} s each, ${x.runs} times${x.fails ? `, ${x.fails} failed` : ''}`),
    tasks.length ? `tasks: ${done.length} of ${tasks.length} done, half of them within ${middle(done.map((t) => t.minutes ?? 0))} min; ${sum(tasks.map((t) => (t.tries ?? []).filter((x) => x.failed).length))} approaches failed` : '',
    pieces.length ? `agents: ${pieces.length} pieces, ${minutes(sum(pieces.map((p) => p.minutes)) * 60_000)} of their time` : '',
    left.length ? `left lying: ${left.length}, the oldest for ${left[0].days} days: efficiency.mjs stalled` : '',
    ...k.advice.map((a) => `- ${a}`),
  ].filter(Boolean).join('\n')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
