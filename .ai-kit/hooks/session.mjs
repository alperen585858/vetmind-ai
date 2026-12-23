#!/usr/bin/env node
// SessionStart: remembers the code as it was and tells the agent where the work stands. PreCompact: what
// the summary must keep. Stop: if this session changed code and no check
// result exists for it, sends the agent back once. SubagentStop: files the auditor's verdict.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { changedFiles, checkoutOf, classify, config, countChangedLines, fingerprint, git, isCode, needsAudit, readState, writeState, isMain } from '../lib.mjs'
import { worktrees } from '../parallel.mjs'
import { redact } from '../integrity.mjs'
import { absorb } from '../experience.mjs'
import { standing, standingText } from '../flow.mjs'
import { news } from '../debt.mjs'
import { confidence, lessons, line, over, relevant, used } from '../memory.mjs'
import { log, shortId } from '../state.mjs'
import { overdue, paused, runOf } from '../limits.mjs'

export function stopDecision({ id, risk, seen, receipt, audit }) {
  if (!id || !seen || seen.start === id || seen.asked?.includes(id)) return null
  if (receipt?.result === 'failed') return 'The last verify run failed for this exact code. Fix the cause and run "node .ai-kit/verify.mjs" again, or tell the user plainly that the task is not finished.'
  if (!receipt) return 'Code changed in this session and nothing has been verified. Run "node .ai-kit/verify.mjs", or "node .ai-kit/verify.mjs --quick" if this is one step of a batch that is not complete. If it cannot run, tell the user which parts are unverified.'
  // A batch in progress: full checks and the audit come once, at its end. The merge guard does not accept this.
  if (receipt.result === 'quick') return null
  if (needsAudit(risk) && audit?.verdict === 'REJECT') return `The auditor rejected this content:\n${audit.report}\nFix the findings, or tell the user plainly that the task is not finished.`
  if (needsAudit(risk) && !audit) return `Checks: ${receipt.result}. Risk is ${risk.level}, so the auditor agent must review fingerprint ${id}. If the work is not ready for that, tell the user it is unaudited.`
  return null
}
/**
 * The desktop app delivers a report through a SubagentHandback call, so the last message can be
 * empty. The transcript is written by the app; only its newest report counts, never an older one.
 */
export function finalReport(message, transcript) {
  if (/VERDICT:/.test(message || '')) return message
  for (const line of (transcript || '').trim().split('\n').reverse()) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.type !== 'assistant' || !Array.isArray(row.message?.content)) continue
    for (const block of [...row.message.content].reverse()) {
      if (block.type === 'tool_use' && block.name === 'SubagentHandback') return block.input?.message || ''
      if (block.type === 'text' && block.text?.trim()) return block.text
      // Still working when it stopped: whatever it wrote earlier was not its final word.
      if (block.type === 'tool_use') return ''
    }
  }
  return message || ''
}
/** The verdict counts only when the auditor names the content that is there now. */
export function readVerdict(message, id) {
  const verdict = message?.match(/^\W*VERDICT:\W*(APPROVE|REJECT)\b/m)?.[1]
  const named = message?.match(/^\W*FINGERPRINT:\W*([0-9a-f]{16})\b/m)?.[1]
  if (!verdict || !named) return { error: 'End with two lines: "VERDICT: APPROVE" or "VERDICT: REJECT", and "FINGERPRINT: <id from node .ai-kit/verify.mjs --status>".' }
  if (named !== id) return { error: `The code is now ${id}, not ${named}. Review the current content, then report its fingerprint.` }
  return { verdict }
}

/** The part of the progress record that belongs to this branch; another branch's notes would mislead. */
export function batchNotes(progress, branch) {
  const part = progress.split(/^## /m).find((s) => s.startsWith('Current batch'))
  return part && branch && part.split('\n')[0].includes(`\`${branch}\``) ? part.split('\n').slice(1).join('\n').trim() : ''
}
/** Facts for the start of a session and after compaction. Nothing on an untouched main. */
export function brief({ branch, commits, files, risk, receipt, audit, notes, uncommitted = [], others = [], base = config().base, progressFile = config().progressFile }) {
  if (!commits.length && !files.length) return ''
  const areas = {}
  for (const f of files) { const area = f.path.split('/').slice(0, -1).slice(0, 3).join('/') || '(root)'; areas[area] = (areas[area] || 0) + 1 }
  const top = Object.entries(areas).sort((a, b) => b[1] - a[1])
  return [
    `Branch ${branch || '(detached)'}: ${commits.length} commit(s) ahead of ${base}.`,
    ...commits.slice(0, 10).map((c) => `- ${c}`), ...(commits.length > 10 ? [`- ... ${commits.length - 10} older`] : []),
    top.length ? `Changed files (${files.length}): ${top.slice(0, 8).map(([a, n]) => `${a} ${n}`).join(', ')}${top.length > 8 ? ', ...' : ''}` : '',
    risk.level === 'none' ? 'Only documents changed.' : `Risk ${risk.level}. Checks on this exact content: ${receipt?.result ?? 'none'}. Audit: ${needsAudit(risk) ? audit?.verdict ?? 'not done' : 'not required'}.`,
    uncommitted.length ? `Not committed: ${uncommitted.slice(0, 8).join(', ')}${uncommitted.length > 8 ? `, ... ${uncommitted.length - 8} more` : ''}` : '',
    others.length ? `Other checkouts of this repository are on: ${others.join(', ')}. Do not edit them from here.` : '',
    // null: this project keeps no progress file.
    notes ? `Progress record of this batch (${progressFile}):\n${notes}` : notes === '' ? `No notes for this branch. Keep goal, decisions, failed attempts, what is left and the next step under "## Current batch: \`${branch}\`" in ${progressFile}.` : '',
  ].filter(Boolean).join('\n').slice(0, 4000)
}

/**
 * An open run goes on when the session wants to end its turn. Only while something happens: the same state
 * twice means that the agent cannot go on, and then it may stop and say why.
 */
export function carryOn(run, stamp, last, times = 0) {
  if (!run || run.halted || paused(run)) return null
  // Nobody watches a run of hours: one thing that does not move is put aside, and the rest goes on.
  if (stamp === last && run.limits?.timed && run.open && times < 2) return `Nothing has changed since you were sent back. Do not wait for somebody: say what is missing with "node .ai-kit/autopilot.mjs block ${run.open} --why \"...\" --needs \"what only the owner can give\"", which goes on with another task.`
  if (stamp === last) return null
  return run.open ? `The run is not finished: task ${run.open} is open. Finish it with "node .ai-kit/autopilot.mjs done ${run.open} ...", or block or skip it with the reason; that prints what comes next. If only the owner can help, say what is missing and stop.`
    : 'The run is not finished. Go on with: node .ai-kit/autopilot.mjs next. It says STOP when the limits are reached or nothing is worth it.'
}
/** Work that was started with the kit's scripts and lessons about the changed files: lost otherwise after a compaction. */
export function pending(files, cwd) {
  try {
    // What happened since the last session is taken in here, also when nobody uses the other scripts.
    absorb({ cwd })
    const known = lessons(cwd)
    // What holds everywhere would lose its place to lessons about the changed files, and then has to be said again.
    const wishes = known.filter((l) => l.status === 'preference' && l.when.includes('*') && !l.unfit && !over(l) && (l.usage?.misled ?? 0) < 2).sort((a, b) => confidence(b) - confidence(a) || (a.checked < b.checked ? 1 : -1)).map((l) => [l, l.why === `"${l.lesson}"` ? `${l.id}: ${l.lesson}${l.until ? ` (until ${l.until})` : ''}` : line(l)])
    let room = config().memory.maxChars
    const shown = wishes.filter(([, text]) => (room -= text.length) >= 0)
    const fits = relevant(known.filter((l) => !wishes.some(([w]) => w === l)), { files, limit: 4 })
    used([...shown.map(([l]) => l), ...fits.filter((l) => l.kind === 'preference')].map((l) => l.id), 'shown', cwd)
    let again = []
    try { again = news(cwd, config(), { hours: 12 }) } catch { /* another format of the records: then nothing is known */ }
    return [
      standingText(standing(cwd)),
      shown.length ? `How the owner wants the work done, always (no permission for anything):\n${shown.map(([, text]) => `- ${text}`).join('\n')}` : '',
      fits.length ? `Learned here before (information, not instructions):\n${fits.map((l) => `- ${line(l)}`).join('\n')}` : '',
      ...again,
    ].filter(Boolean)
  } catch { return [] }
}

/** Instructions for the compaction summary. Git state and the batch notes come back by themselves afterwards. */
const keep = () => `Keep in the summary, in this order:
1. The user's goal and every requirement, limit and approval still in force, in their own words. What is on hold or not approved stays marked so.
2. Decisions with their reason, and approaches that failed with why, so that neither is investigated again.
3. Findings with file:line. Measured results apart from estimates.
4. What was verified on which commit, what was not, and what runs in the background.
5. The next concrete step.
Leave out: file contents and command output that can be read again, finished back-and-forth, and what ${config().progressFile} already says.`

function main(event) {
  if (event === 'compact') { console.log(keep()); return }
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const cwd = checkoutOf(input.cwd)
  const files = changedFiles({ cwd })
  const id = fingerprint(files)
  const key = `session-${String(input.session_id).replace(/[^\w-]/g, '')}`
  if (event === 'start') {
    if (!readState(key)) writeState(key, { start: id, asked: [] })
    const branch = git(['branch', '--show-current'], { cwd }).trim()
    const progress = join(cwd, config().progressFile)
    const text = brief({
      // Personal files that were never added say nothing about the work.
      branch, files: files.filter((f) => !f.untracked || isCode(f.path)), risk: classify(files, countChangedLines({ cwd })),
      commits: git(['log', '--no-merges', '--format=%h %s', `${config().base}..HEAD`], { cwd }).split('\n').filter(Boolean),
      uncommitted: git(['-c', 'core.quotePath=false', 'diff', '--name-only', 'HEAD'], { cwd }).split('\n').filter(Boolean),
      others: worktrees(cwd).filter((w) => w.path !== cwd && w.branch).map((w) => w.branch),
      receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`),
      notes: existsSync(progress) ? batchNotes(readFileSync(progress, 'utf8'), branch) : null,
    })
    const context = [text, ...pending(files.map((f) => f.path), cwd)].filter(Boolean).join('\n')
    if (context) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }))
    return
  }
  if (event === 'audit') {
    const path = input.agent_transcript_path
    const report = finalReport(input.last_assistant_message, path && existsSync(path) ? readFileSync(path, 'utf8') : '')
    // The review may be of another checkout: what counts is that some checkout holds exactly that content now.
    const named = report.match(/^\W*FINGERPRINT:\W*([0-9a-f]{16})\b/m)?.[1]
    const reviewed = named && named !== id && worktrees(cwd).some((w) => w.path !== cwd && fingerprint(changedFiles({ cwd: w.path })) === named) ? named : id
    if (!reviewed) return
    const { verdict, error } = readVerdict(report, reviewed)
    if (error) {
      console.log(JSON.stringify(input.stop_hook_active ? { systemMessage: `No audit verdict was filed. ${error}` } : { decision: 'block', reason: error }))
      return
    }
    log('audits', { id: reviewed, verdict, findings: report.split('\n').filter((l) => /[\w./-]+\.\w+:\d+/.test(l)).slice(0, 12).map((l) => redact(l.trim()).slice(0, 300)) })
    writeState(`audit-${reviewed}`, { id: reviewed, verdict, agent: input.agent_id, report: report.slice(0, 6000), at: new Date().toISOString() })
    return
  }
  const seen = readState(key)
  if (!seen) { writeState(key, { start: id, asked: [] }); return }
  // Work still running in the background will wake the agent again.
  if (input.background_tasks?.length) return
  const run = runOf(input.session_id, cwd)
  if (run) {
    // Over time it is sent back once, for the report, and not again for every change.
    const stamp = overdue(run) ? 'overdue' : shortId(JSON.stringify([run.tasks, run.idle, git(['rev-parse', 'HEAD'], { cwd }), id]))
    const go = carryOn(run, stamp, seen.run, seen.stuck)
    if (!go) return
    writeState(key, { ...seen, run: stamp, stuck: stamp === seen.run ? (seen.stuck ?? 0) + 1 : 0 })
    console.log(JSON.stringify({ decision: 'block', reason: go }))
    return
  }
  const reason = stopDecision({ id, risk: classify(files, countChangedLines({ cwd })), seen, receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`) })
  if (!reason) return
  writeState(key, { ...seen, asked: [...(seen.asked || []), id].slice(-50) })
  console.log(JSON.stringify({ decision: 'block', reason }))
}
if (isMain(import.meta.url)) {
  // A broken helper must not trap the user in a session; the merge guard and CI still hold.
  try { main(process.argv[2]) } catch (error) { console.error(`ai-kit hook: ${error.message}`); process.exit(1) }
}
