#!/usr/bin/env node
// Connects the Starter Kit's own hooks to VetMind. They hold the limits of an autopilot run and ask the owner
// before one starts; VetMind's guard and session hooks keep judging everything else. Use: docs/engineering/AI_KIT.md.
//   guard (PreToolUse), start (SessionStart), stop (Stop)
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '../../.ai-kit')
const mode = process.argv[2]
try {
  const text = readFileSync(0, 'utf8')
  // The kit's merge check calls gh, which is signed in through this folder here (see guard.mjs).
  const env = { ...process.env, GH_CONFIG_DIR: process.env.GH_CONFIG_DIR || join(homedir(), '.gh-config'), PATH: `${process.env.PATH}:${join(homedir(), '.local/bin')}` }
  const kit = (script, ...args) => spawnSync(process.execPath, [join(KIT, 'hooks', script), ...args], { input: text, encoding: 'utf8', env })
  const pass = (r) => { process.stdout.write(r.stdout ?? ''); process.stderr.write(r.stderr ?? ''); process.exitCode = r.status ?? 2 }
  if (mode === 'guard') pass(kit('guard.mjs'))
  else {
    const input = JSON.parse(text)
    const { checkoutOf, changedFiles, git } = await import('../../.ai-kit/lib.mjs')
    const cwd = checkoutOf(input.cwd)
    if (mode === 'start') {
      // The kit notes where the session began; its summary is left out, because VetMind's hook prints one.
      kit('session.mjs', 'start')
      const { pending } = await import('../../.ai-kit/hooks/session.mjs')
      const lines = pending(git(['branch', '--show-current'], { cwd }).trim(), changedFiles({ cwd }).map((f) => f.path), cwd)
      if (lines.length) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') } }))
    } else if (mode === 'stop') {
      // Only a session that works on a run is sent back here; unverified work is the matter of VetMind's hook.
      const { runOf } = await import('../../.ai-kit/limits.mjs')
      if (runOf(input.session_id, cwd)) pass(kit('session.mjs', 'stop'))
    }
  }
} catch (error) {
  console.error(`ai-kit hook: ${error.message}`)
  // Only exit code 2 blocks: the guard must hold, a broken helper must not trap anybody in a session.
  process.exitCode = mode === 'guard' ? 2 : 1
}
