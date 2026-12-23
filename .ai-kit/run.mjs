#!/usr/bin/env node
// Runs one command, keeps its whole output in a file and prints the part that matters.
//   node .ai-kit/run.mjs npm test
// No shell is started: for pipes or &&, name one yourself (bash -c "..."). The exit code is the command's own.
import { spawn } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isMain } from './lib.mjs'
import { worked } from './limits.mjs'

const SHORT = { lines: 60, chars: 6000 }
const FAILURE = /\b(fail(ed|ure|ures|ing|s)?|error(s|ed)?|\w*(Error|Exception)|panic(ked)?|not ok|traceback|fatal|unresolved|undefined reference)\b|[✖✗✘×]|^E\s{2,}/i
// "0 failed", "fail 0" and "errors: 0" say nothing; a passing test may have "error" in its title.
const HARMLESS = /\b(0|no) (fail\w*|errors?)\b|\b(fail\w*|errors?)\W{1,3}0\b/gi
const PASSED = /^\s*(ok \d|✓|✔|PASS\b|# Subtest)/
/** What of a line can speak of a failure: nothing of a passing test, and no count of zero. */
export const suspicious = (line) => (PASSED.test(line) ? '' : line.replace(HARMLESS, ''))
const LONG = 300
/** Without colours; a progress line that rewrote itself counts as its last state. */
const clean = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((line) => { const l = line.replace(/\r$/, ''); return l.slice(l.lastIndexOf('\r') + 1) }).join('\n').trimEnd()
// The reason often stands at the end of a long line, so both ends are shown.
const cut = (line) => (line.length > LONG ? `${line.slice(0, LONG / 2)} ... (${line.length} characters) ... ${line.slice(-LONG / 2)}` : line)

/**
 * Short output whole; of long output the end, and for a failure the lines that name it, with numbers.
 * It is a search for usual words, so the file stays the truth: unless `complete`, the caller names it.
 */
export function condense(output, ok) {
  const text = clean(output)
  const lines = text ? text.split('\n') : []
  if (lines.length <= SHORT.lines && text.length <= SHORT.chars) return { lines: lines.length, shown: lines.length, complete: true, text }
  const from = Math.max(0, lines.length - (ok ? 8 : 15))
  const picked = new Set()
  if (!ok) {
    for (let i = 0; i < from && picked.size < 45; i++) {
      // A line of a minified file can have a million characters; the start is enough to judge it.
      const start = lines[i].slice(0, 500)
      if (FAILURE.test(suspicious(start))) for (let j = i; j < Math.min(i + 4, from); j++) picked.add(j)
    }
  }
  const out = []
  let last = -1
  for (const i of [...[...picked].sort((a, b) => a - b), ...lines.slice(from).map((_, n) => from + n)]) {
    if (i > last + 1) out.push(`... ${i - last - 1} lines`)
    out.push(`${i + 1}: ${cut(lines[i])}`)
    last = i
  }
  return { lines: lines.length, shown: picked.size + lines.length - from, complete: false, text: out.join('\n') }
}
const DAY = 24 * 60 * 60 * 1000
/** A folder only this user can open, because output may hold private values. Those of earlier days go. */
function logFile(dir = tmpdir()) {
  for (const name of readdirSync(dir)) {
    const old = join(dir, name)
    // Another user's folder, or one that just went, is no reason to stop.
    if (/^ai-kit-output-\w{6}$/.test(name)) try { if (Date.now() - statSync(old).mtimeMs > DAY) rmSync(old, { recursive: true }) } catch { /* stays */ }
  }
  return join(mkdtempSync(join(dir, 'ai-kit-output-')), 'output.log')
}
export function keepOutput(text) {
  const path = logFile()
  writeFileSync(path, text, { mode: 0o600 })
  return path
}

const SEARCHED = 64 * 1024 * 1024
/** The whole file, or of a huge one the end. */
function readBack(path) {
  const { size } = statSync(path)
  if (size <= SEARCHED) return { output: readFileSync(path, 'utf8'), huge: false }
  const end = Buffer.alloc(64 * 1024)
  const fd = openSync(path, 'r')
  readSync(fd, end, 0, end.length, size - end.length)
  closeSync(fd)
  return { output: end.toString('utf8'), huge: true }
}
async function main([command, ...args]) {
  if (!command) { console.error('usage: node .ai-kit/run.mjs <command> [arguments]'); return 2 }
  const path = logFile()
  const fd = openSync(path, 'w', 0o600)
  const started = Date.now()
  const r = await new Promise((done) => {
    const child = spawn(command, args, { stdio: ['inherit', fd, fd] })
    // Stopping this script stops the command too; what it printed so far is then reported as usual.
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal))
    child.on('error', (error) => done({ error }))
    child.on('close', (status, signal) => done({ status, signal }))
  })
  closeSync(fd)
  worked(started)
  const { output, huge } = readBack(path)
  const { text, lines, shown, complete } = condense(output, r.status === 0)
  const how = r.error ? `could not run: ${r.error.message}` : r.signal ? `stopped by ${r.signal}` : `exit ${r.status}`
  const size = huge ? 'too large to search, only the end is shown' : `${lines} lines${complete ? '' : `, ${shown} shown`}`
  console.log(`${how}  ${((Date.now() - started) / 1000).toFixed(1)}s  ${size}${complete && !huge ? '' : `; all of it: ${path}`}`)
  if (text) console.log(text)
  if (complete && !huge) rmSync(dirname(path), { recursive: true, force: true })
  return r.error ? 127 : r.signal ? 128 + constants.signals[r.signal] : r.status
}
if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
