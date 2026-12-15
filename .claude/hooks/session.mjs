#!/usr/bin/env node
// SessionStart: remembers the code as it was. Stop: if this session changed code and no check
// result exists for it, sends the agent back once. SubagentStop: files the auditor's verdict.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { changedFiles, classify, countChangedLines, fingerprint, needsAudit, readState, writeState } from '../../scripts/quality/lib.mjs'

export function stopDecision({ id, risk, seen, receipt, audit }) {
  if (!id || !seen || seen.start === id || seen.asked?.includes(id)) return null
  if (receipt?.result === 'failed') return 'The last verify run failed for this exact code. Fix the cause and run "npm run verify" again, or tell the user plainly that the task is not finished.'
  if (!receipt) return 'Code changed in this session and nothing has been verified. Run "npm run verify". If it cannot run, tell the user which parts are unverified.'
  if (needsAudit(risk) && audit?.verdict === 'REJECT') return `The auditor rejected this content:\n${audit.report}\nFix the findings, or tell the user plainly that the task is not finished.`
  if (needsAudit(risk) && !audit) return `Checks: ${receipt.result}. Risk is ${risk.level}, so the auditor agent must review fingerprint ${id}. If the work is not ready for that, tell the user it is unaudited.`
  return null
}
/** The verdict counts only when the auditor names the content that is there now. */
export function readVerdict(message, id) {
  const verdict = message?.match(/^\W*VERDICT:\W*(APPROVE|REJECT)\b/m)?.[1]
  const named = message?.match(/^\W*FINGERPRINT:\W*([0-9a-f]{16})\b/m)?.[1]
  if (!verdict || !named) return { error: 'End with two lines: "VERDICT: APPROVE" or "VERDICT: REJECT", and "FINGERPRINT: <id from npm run verify -- --status>".' }
  if (named !== id) return { error: `The code is now ${id}, not ${named}. Review the current content, then report its fingerprint.` }
  return { verdict }
}

function main(event) {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const files = changedFiles()
  const id = fingerprint(files)
  const key = `session-${String(input.session_id).replace(/[^\w-]/g, '')}`
  if (event === 'start') {
    if (!readState(key)) writeState(key, { start: id, asked: [] })
    return
  }
  if (event === 'audit') {
    if (!id) return
    const { verdict, error } = readVerdict(input.last_assistant_message, id)
    if (error) { if (!input.stop_hook_active) console.log(JSON.stringify({ decision: 'block', reason: error })); return }
    writeState(`audit-${id}`, { id, verdict, agent: input.agent_id, report: input.last_assistant_message.slice(0, 6000), at: new Date().toISOString() })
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
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // A broken helper must not trap the user in a session; the merge guard and CI still hold.
  try { main(process.argv[2]) } catch (error) { console.error(`quality hook: ${error.message}`); process.exit(1) }
}
