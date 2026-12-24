#!/usr/bin/env node
// SessionStart: remembers the code as it was and tells the agent where the work stands. PreCompact: what
// the summary must keep. Stop: if this session changed code and no check
// result exists for it, sends the agent back once. SubagentStop: files the auditor's verdict.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changedFiles, checkoutOf, classify, countChangedLines, fingerprint, git, isCode, needsAudit, readState, writeState, isMain } from '../../scripts/quality/lib.mjs'
import { worktrees } from '../../scripts/quality/parallel.mjs'

export function stopDecision({ id, risk, seen, receipt, audit }) {
  if (!id || !seen || seen.start === id || seen.asked?.includes(id)) return null
  if (receipt?.result === 'failed') return 'The last verify run failed for this exact code. Fix the cause and run "npm run verify" again, or tell the user plainly that the task is not finished.'
  if (!receipt) return 'Code changed in this session and nothing has been verified. Run "npm run verify", or "npm run verify -- --quick" if this is one step of a batch that is not complete. If it cannot run, tell the user which parts are unverified.'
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
  if (!verdict || !named) return { error: 'End with two lines: "VERDICT: APPROVE" or "VERDICT: REJECT", and "FINGERPRINT: <id from npm run verify -- --status>".' }
  if (named !== id) return { error: `The code is now ${id}, not ${named}. Review the current content, then report its fingerprint.` }
  return { verdict }
}

/**
 * An approval speaks for every changed code file, so each one is named: read, or left out with a reason.
 * Without this a file nobody opened is approved with the rest. `missing` has no usable line.
 */
export function coverage(report, paths) {
  const said = new Map()
  for (const [, line] of (report || '').matchAll(/^\W*FILE:[ \t]*(.+)$/gm)) {
    const [, path, state] = line.replace(/[`*]/g, '').trim().match(/^(.+?)\s+[-–—]\s+(reviewed|not reviewed:\s*\S.*)$/i) || []
    if (path) said.set(path, state)
  }
  return {
    missing: paths.filter((p) => !said.has(p)),
    skipped: paths.filter((p) => /^not/i.test(said.get(p) || '')).map((p) => `${p} - ${said.get(p)}`),
  }
}

/** The fingerprint of another checkout, worked out in a process of its own so that several run at once. */
const idInChild = (path, signal) => new Promise((done, fail) => {
  execFile(process.execPath, [fileURLToPath(import.meta.url), 'id', path], { signal }, (error, out) => (error ? fail(error) : done(out.trim())))
})
/** Checkouts the auditor's own commands and reads name come first: that is where the review ran. */
export function namedFirst(paths, transcript) {
  const text = transcript.replaceAll('\\\\', '/')
  const named = (path) => text.split(path.replaceAll('\\', '/')).slice(1).some((after) => !/^[\w.-]/.test(after))
  return [...paths.filter(named), ...paths.filter((p) => !named(p))]
}
/**
 * Whether another checkout holds exactly the content the auditor named. Several are asked at once: one
 * after the other took longer than the hook may run (issue 486). One that cannot be read or hangs does
 * not cost the verdict. `late` means time ran out first, so the answer is unknown.
 */
export async function heldElsewhere(named, paths, { idOf = idInChild, limitMs = 14_000, width = 8 } = {}) {
  const queue = [...paths]
  const stop = new AbortController()
  let timer
  const late = new Promise((done) => { timer = setTimeout(() => done({ found: false, late: true }), limitMs) })
  const ask = async (found) => {
    while (queue.length && !stop.signal.aborted) {
      const path = queue.shift()
      const id = await idOf(path, stop.signal).catch(() => null)
      if (id === named) found({ found: true, late: false, path })
    }
  }
  const search = new Promise((found) => {
    Promise.all(Array.from({ length: width }, () => ask(found))).then(() => found({ found: false, late: false }))
  })
  try { return await Promise.race([search, late]) } finally { clearTimeout(timer); stop.abort() }
}
/** The part of the progress record that belongs to this branch; another branch's notes would mislead. */
export function batchNotes(progress, branch) {
  const part = progress.split(/^## /m).find((s) => s.startsWith('Current batch'))
  return part && branch && part.split('\n')[0].includes(`\`${branch}\``) ? part.split('\n').slice(1).join('\n').trim() : ''
}
/** Facts for the start of a session and after compaction. Nothing on an untouched main. */
export function brief({ branch, commits, files, risk, receipt, audit, notes, uncommitted = [], others = [] }) {
  if (!commits.length && !files.length) return ''
  const areas = {}
  for (const f of files) { const area = f.path.split('/').slice(0, f.path.startsWith('src/') ? 3 : -1).join('/') || '(root)'; areas[area] = (areas[area] || 0) + 1 }
  const top = Object.entries(areas).sort((a, b) => b[1] - a[1])
  return [
    `Branch ${branch || '(detached)'}: ${commits.length} commit(s) ahead of origin/main.`,
    ...commits.slice(0, 10).map((c) => `- ${c}`), ...(commits.length > 10 ? [`- ... ${commits.length - 10} older`] : []),
    top.length ? `Changed files (${files.length}): ${top.slice(0, 8).map(([a, n]) => `${a} ${n}`).join(', ')}${top.length > 8 ? ', ...' : ''}` : '',
    risk.level === 'none' ? 'Only documents changed.' : `Risk ${risk.level}. Checks on this exact content: ${receipt?.result ?? 'none'}. Audit: ${needsAudit(risk) ? audit?.verdict ?? 'not done' : 'not required'}.`,
    uncommitted.length ? `Not committed: ${uncommitted.slice(0, 8).join(', ')}${uncommitted.length > 8 ? `, ... ${uncommitted.length - 8} more` : ''}` : '',
    others.length ? `Other checkouts of this repository are on: ${others.join(', ')}. Do not edit them from here.` : '',
    notes ? `Progress record of this batch (AUTONOMOUS_PROGRESS.md):\n${notes}` : `No notes for this branch. Keep goal, decisions, failed attempts, what is left and the next step under "## Current batch: \`${branch}\`" in AUTONOMOUS_PROGRESS.md.`,
  ].filter(Boolean).join('\n').slice(0, 4000)
}

/** Instructions for the compaction summary. Git state and the batch notes come back by themselves afterwards. */
export const KEEP = `Keep in the summary, in this order:
1. The user's goal and every requirement, limit and approval still in force, in their own words. What is on hold or not approved stays marked so.
2. Decisions with their reason, and approaches that failed with why, so that neither is investigated again.
3. Findings with file:line. Measured results apart from estimates.
4. What was verified on which commit, what was not, and what runs in the background.
5. The next concrete step.
Leave out: file contents and command output that can be read again, finished back-and-forth, and what AUTONOMOUS_PROGRESS.md already says.`

async function main(event) {
  if (event === 'compact') { console.log(KEEP); return }
  if (event === 'id') { console.log(fingerprint(changedFiles({ cwd: process.argv[3] })) ?? ''); return }
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const cwd = checkoutOf(input.cwd)
  const files = changedFiles({ cwd })
  const id = fingerprint(files)
  const key = `session-${String(input.session_id).replace(/[^\w-]/g, '')}`
  if (event === 'start') {
    if (!readState(key)) writeState(key, { start: id, asked: [] })
    const branch = git(['branch', '--show-current'], { cwd }).trim()
    const progress = join(cwd, 'AUTONOMOUS_PROGRESS.md')
    const text = brief({
      // Personal files that were never added say nothing about the work.
      branch, files: files.filter((f) => !f.untracked || isCode(f.path)), risk: classify(files, countChangedLines({ cwd })),
      commits: git(['log', '--no-merges', '--format=%h %s', 'origin/main..HEAD'], { cwd }).split('\n').filter(Boolean),
      uncommitted: git(['diff', '--name-only', 'HEAD'], { cwd }).split('\n').filter(Boolean),
      others: worktrees(cwd).filter((w) => w.path !== cwd && w.branch).map((w) => w.branch),
      receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`),
      notes: existsSync(progress) ? batchNotes(readFileSync(progress, 'utf8'), branch) : '',
    })
    if (text) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }))
    return
  }
  if (event === 'audit') {
    const path = input.agent_transcript_path
    const transcript = path && existsSync(path) ? readFileSync(path, 'utf8') : ''
    const report = finalReport(input.last_assistant_message, transcript)
    // The review may be of another checkout: what counts is that some checkout holds exactly that content now.
    const named = report.match(/^\W*FINGERPRINT:\W*([0-9a-f]{16})\b/m)?.[1]
    const held = named && named !== id ? await heldElsewhere(named, namedFirst(worktrees(cwd).map((w) => w.path).filter((p) => p !== cwd), transcript)) : { found: false, late: false }
    const reviewed = held.found ? named : id
    const read = held.late
      ? { error: `The checkout that holds ${named} was not found in time. End with the same two lines again; if that fails too, the main session has to enter the reviewed checkout and start the audit there.` }
      : reviewed || !named ? readVerdict(report, reviewed) : { error: `No checkout holds ${named} now. Review the current content, then report its fingerprint.` }
    const { verdict } = read
    const { missing, skipped } = coverage(report, (held.path ? changedFiles({ cwd: held.path }) : files).map((f) => f.path).filter(isCode))
    const error = read.error || (verdict === 'APPROVE' && missing.length
      ? `The approval does not name ${missing.length} changed file(s): ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', ...' : ''}. Review them, then send the whole report again with one line per file from "npm run -s verify -- --files": "FILE: <path> - reviewed" or "FILE: <path> - not reviewed: <why>".`
      : null)
    if (error) {
      console.log(JSON.stringify(input.stop_hook_active ? { systemMessage: `No audit verdict was filed. ${error}` } : { decision: 'block', reason: error }))
      return
    }
    writeState(`audit-${reviewed}`, { id: reviewed, verdict, skipped, agent: input.agent_id, report: report.slice(0, 6000), at: new Date().toISOString() })
    return
  }
  const seen = readState(key)
  if (!seen) { writeState(key, { start: id, asked: [] }); return }
  // Work still running in the background will wake the agent again.
  if (input.background_tasks?.length) return
  const reason = stopDecision({ id, risk: classify(files, countChangedLines({ cwd })), seen, receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`) })
  if (!reason) return
  writeState(key, { ...seen, asked: [...(seen.asked || []), id].slice(-50) })
  console.log(JSON.stringify({ decision: 'block', reason }))
}
if (isMain(import.meta.url)) {
  // A broken helper must not trap the user in a session; the merge guard and CI still hold.
  try { await main(process.argv[2]) } catch (error) { console.error(`quality hook: ${error.message}`); process.exit(1) }
}
