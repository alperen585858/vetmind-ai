#!/usr/bin/env node
// SessionStart: remembers the code as it was and tells the agent where the work stands. Stop: if this session changed code and no check
// result exists for it, sends the agent back once. SubagentStop: files the auditor's verdict.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, changedFiles, classify, countChangedLines, fingerprint, git, isCode, needsAudit, readState, writeState, isMain } from '../../scripts/quality/lib.mjs'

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

/** The part of the progress record that belongs to this branch; another branch's notes would mislead. */
export function batchNotes(progress, branch) {
  const part = progress.split(/^## /m).find((s) => s.startsWith('Current batch'))
  return part && branch && part.split('\n')[0].includes(`\`${branch}\``) ? part.split('\n').slice(1).join('\n').trim() : ''
}
/** Facts for the start of a session and after compaction. Nothing on an untouched main. */
export function brief({ branch, commits, files, risk, receipt, audit, notes }) {
  if (!commits.length && !files.length) return ''
  const areas = {}
  for (const f of files) { const area = f.path.split('/').slice(0, f.path.startsWith('src/') ? 3 : -1).join('/') || '(root)'; areas[area] = (areas[area] || 0) + 1 }
  const top = Object.entries(areas).sort((a, b) => b[1] - a[1])
  return [
    `Branch ${branch || '(detached)'}: ${commits.length} commit(s) ahead of origin/main.`,
    ...commits.slice(0, 10).map((c) => `- ${c}`), ...(commits.length > 10 ? [`- ... ${commits.length - 10} older`] : []),
    top.length ? `Changed files (${files.length}): ${top.slice(0, 8).map(([a, n]) => `${a} ${n}`).join(', ')}${top.length > 8 ? ', ...' : ''}` : '',
    risk.level === 'none' ? 'Only documents changed.' : `Risk ${risk.level}. Checks on this exact content: ${receipt?.result ?? 'none'}. Audit: ${needsAudit(risk) ? audit?.verdict ?? 'not done' : 'not required'}.`,
    notes ? `Progress record of this batch (AUTONOMOUS_PROGRESS.md):\n${notes}` : '',
  ].filter(Boolean).join('\n').slice(0, 4000)
}

function main(event) {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const files = changedFiles()
  const id = fingerprint(files)
  const key = `session-${String(input.session_id).replace(/[^\w-]/g, '')}`
  if (event === 'start') {
    if (!readState(key)) writeState(key, { start: id, asked: [] })
    const branch = git(['branch', '--show-current']).trim()
    const progress = join(ROOT, 'AUTONOMOUS_PROGRESS.md')
    const text = brief({
      // Personal files that were never added say nothing about the work.
      branch, files: files.filter((f) => !f.untracked || isCode(f.path)), risk: classify(files, countChangedLines()),
      commits: git(['log', '--no-merges', '--format=%h %s', 'origin/main..HEAD']).split('\n').filter(Boolean),
      receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`),
      notes: existsSync(progress) ? batchNotes(readFileSync(progress, 'utf8'), branch) : '',
    })
    if (text) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }))
    return
  }
  if (event === 'audit') {
    if (!id) return
    const path = input.agent_transcript_path
    const report = finalReport(input.last_assistant_message, path && existsSync(path) ? readFileSync(path, 'utf8') : '')
    const { verdict, error } = readVerdict(report, id)
    if (error) {
      console.log(JSON.stringify(input.stop_hook_active ? { systemMessage: `No audit verdict was filed. ${error}` } : { decision: 'block', reason: error }))
      return
    }
    writeState(`audit-${id}`, { id, verdict, agent: input.agent_id, report: report.slice(0, 6000), at: new Date().toISOString() })
    return
  }
  const seen = readState(key)
  if (!seen) { writeState(key, { start: id, asked: [] }); return }
  // Work still running in the background will wake the agent again.
  if (input.background_tasks?.length) return
  const reason = stopDecision({ id, risk: classify(files, countChangedLines()), seen, receipt: id && readState(`verify-${id}`), audit: id && readState(`audit-${id}`) })
  if (!reason) return
  writeState(key, { ...seen, asked: [...(seen.asked || []), id].slice(-50) })
  console.log(JSON.stringify({ decision: 'block', reason }))
}
if (isMain(import.meta.url)) {
  // A broken helper must not trap the user in a session; the merge guard and CI still hold.
  try { main(process.argv[2]) } catch (error) { console.error(`quality hook: ${error.message}`); process.exit(1) }
}
