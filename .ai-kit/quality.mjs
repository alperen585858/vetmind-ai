#!/usr/bin/env node
// Where does this codebase cost the most, and is it getting better? Read from git and the verify runs.
//   node .ai-kit/quality.mjs              hotspots, files that change together, how the checks do, trend
//   node .ai-kit/quality.mjs <path>       what history says about one file, before changing it
//   node .ai-kit/quality.mjs --json
import { config, git, isCode, isMain, isTest, matches } from './lib.mjs'
import { tree } from './docs.mjs'
import { SOURCE } from './hygiene.mjs'
import { cli, load, options, readLog, save, today } from './state.mjs'

const DAYS = 180
const REPAIR = /^(fix|hotfix|revert|bug)\b|\b(bug|regression|hotfix)\b/i
const BRANCH = /\b(if|elif|for|while|case|when|catch|except|match)\b|&&|\|\||\?\s/g

/** [{repair, subject, files}] of the last months, newest first. Large commits are moves, not work. */
export function history(cwd, days = DAYS, until = 'HEAD') {
  const text = git(['log', '--no-merges', '--no-renames', `--since=${days} days ago`, '-n', '3000', '--name-only', '--format=%x01%H%x00%s%x00%b%x02', until, '--'], { cwd })
  const all = text.split('\x01').filter(Boolean).map((part) => {
    const [head, files = ''] = part.split('\x02')
    const [sha, subject = '', body = ''] = head.split('\0')
    return { sha, subject, body, files: files.split('\n').filter(Boolean) }
  })
  // What autopilot.mjs did, or took back, says nothing about where the project itself is restless.
  const own = new Set(all.filter((x) => /^Task: [0-9a-f]{8}$/m.test(x.body)).map((x) => x.sha))
  return all.filter((x) => !own.has(x.sha) && !own.has(/^This reverts commit ([0-9a-f]{40})/m.exec(x.body)?.[1]))
    .map(({ sha, subject, files }) => ({ commit: sha.slice(0, 7), subject, repair: REPAIR.test(subject), files }))
}
export const complexity = (text) => (text.match(BRANCH) ?? []).length

/** A commit of more files than this is a sweep: that two of them were in it says nothing about the two. */
const CLOSE = 5
/** Does this file load the other one in the open? Then nobody is surprised that they change together. */
const names = (text, other) => { const stem = other.split('/').pop().replace(/\.\w+$/, ''); return text.split('\n').some((l) => /^\s*(import|export|from|use|using|require|include|#include|@import|const|let|var)\b/.test(l) && new RegExp(`(^|[/."'\\s])${stem.replace(/[^\w]/g, '\\$&')}(\\.\\w+)?["';\\s)]*(\\)|;|$|\\s)`).test(l)) }
export function quality(repo, commits, { c = config() } = {}) {
  const product = new Set(repo.paths.filter((p) => SOURCE.test(p) && isCode(p, c) && !isTest(p, c) && !matches(p, ['.ai-kit/**', '.claude/**'])))
  const tests = repo.paths.filter((p) => isTest(p, c) && SOURCE.test(p))
  const files = new Map()
  const pairs = new Map()
  const near = new Map()
  for (const { files: all, repair } of commits) {
    const mine = all.filter((f) => product.has(f))
    const tested = all.some((f) => isTest(f, c))
    for (const f of mine) {
      const x = files.get(f) ?? files.set(f, { path: f, changes: 0, repairs: 0, untested: 0 }).get(f)
      x.changes++; if (repair) x.repairs++; if (!tested) x.untested++
    }
    if (mine.length > 1 && mine.length <= 15) for (const [i, a] of mine.entries()) for (const b of mine.slice(i + 1)) { const key = [a, b].sort().join('\0'); pairs.set(key, (pairs.get(key) ?? 0) + 1); if (mine.length <= CLOSE) near.set(key, (near.get(key) ?? 0) + 1) }
  }
  const testText = tests.map((p) => [p, repo.text(p)])
  for (const x of files.values()) {
    const text = repo.text(x.path)
    const stem = x.path.split('/').pop().replace(/\.\w+$/, '')
    Object.assign(x, { lines: text.split('\n').length, complexity: complexity(text), tests: testText.filter(([p, t]) => p.includes(stem) || new RegExp(`\\b${stem.replace(/[^\w]/g, '.')}\\b`).test(t)).map(([p]) => p) })
    // Often changed, hard to read and often repaired: each alone is normal, together they are where bugs live.
    x.heat = Math.round(x.changes * Math.sqrt(x.complexity + 1) * (1 + (2 * x.repairs) / x.changes))
  }
  const hot = [...files.values()].filter((x) => x.changes > 1).sort((a, b) => b.heat - a.heat)
  const coupled = [...pairs].map(([key, n]) => { const [a, b] = key.split('\0'); return { a, b, together: n, share: n / Math.min(files.get(a).changes, files.get(b).changes), close: near.get(key) ?? 0 } })
    // Neighbours are expected to change together; distant files are a hidden dependency.
    .filter((p) => p.together >= 4 && p.share >= 0.6 && p.a.split('/').slice(0, -1).join('/') !== p.b.split('/').slice(0, -1).join('/')).sort((x, y) => y.together * y.share - x.together * x.share)
  for (const p of coupled) p.hidden = p.close >= 4 && !names(repo.text(p.a), p.b) && !names(repo.text(p.b), p.a)
  return { hot, coupled, commits: commits.length, repairs: commits.filter((x) => x.repair).length }
}

/** What the verify runs say: how often the first full run passes, what fails, what contradicts itself. */
export function checks(runs) {
  const full = runs.filter((r) => !r.quick)
  const byContent = Map.groupBy ? Map.groupBy(full, (r) => r.id) : full.reduce((m, r) => m.set(r.id, [...(m.get(r.id) ?? []), r]), new Map())
  const branches = new Map()
  for (const r of full) if (!branches.has(r.branch)) branches.set(r.branch, r)
  const failed = {}
  const seconds = {}
  for (const r of runs) {
    if (r.failed) failed[r.failed] = (failed[r.failed] ?? 0) + 1
    for (const s of r.steps ?? []) if (s.reused === undefined) (seconds[s.name] ??= []).push(s.seconds)
  }
  const flaky = [...new Set([...byContent.values()].flatMap((list) => list.filter((r) => r.failed && list.some((o) => o.at > r.at && !o.failed && o.steps?.some((s) => s.name === r.failed))).map((r) => r.failed)))]
  return {
    runs: full.length,
    first: branches.size ? [...branches.values()].filter((r) => r.result === 'passed').length / branches.size : null,
    failed: Object.entries(failed).sort((a, b) => b[1] - a[1]),
    slow: Object.entries(seconds).map(([name, s]) => [name, s.reduce((a, b) => a + b, 0) / s.length]).sort((a, b) => b[1] - a[1]),
    flaky,
  }
}
const percent = (n) => `${Math.round(n * 100)}%`
export function snapshotOf(q, runs) {
  const top = q.hot.slice(0, 10)
  return { at: today(), repairShare: q.commits ? q.repairs / q.commits : 0, heat: top.reduce((n, x) => n + x.heat, 0), untestedHot: top.filter((x) => !x.tests.length).length, firstPass: runs.first }
}
export function trend(before, now) {
  if (!before) return 'no earlier measurement to compare with'
  const change = (a, b, show) => `${show(a)} -> ${show(b)}`
  return [`since ${before.at}: repairs among commits ${change(before.repairShare, now.repairShare, percent)}`, `heat of the top ten ${change(before.heat, now.heat, String)}`, `of those without a test ${change(before.untestedHot, now.untestedHot, String)}`,
    before.firstPass !== null && now.firstPass !== null ? `first full check passed ${change(before.firstPass, now.firstPass, percent)}` : ''].filter(Boolean).join('; ')
}
export function about(path, q) {
  const x = q.hot.find((f) => f.path === path)
  const partners = q.coupled.filter((p) => p.a === path || p.b === path).map((p) => `${p.a === path ? p.b : p.a} (${percent(p.share)})`)
  return [
    x ? `${path}: ${x.changes} changes, ${x.repairs} of them repairs, ${x.untested} without a test; ${x.lines} lines, ${x.complexity} branches; rank ${q.hot.indexOf(x) + 1} of ${q.hot.length}` : `${path}: changed at most once in ${DAYS} days`,
    x ? `tests that name it: ${x.tests.slice(0, 6).join(', ') || 'none'}` : '',
    partners.length ? `usually changes together with: ${partners.join(', ')}` : '',
  ].filter(Boolean).join('\n')
}

if (isMain(import.meta.url)) cli((argv) => {
  const o = options(argv, { flags: ['json'] })
  const q = quality(tree(), history())
  if (o._.length) return o._.map((p) => about(p, q)).join('\n')
  const runs = checks(readLog('runs'))
  const now = snapshotOf(q, runs)
  const kept = load('quality', [])
  const text = o.json ? JSON.stringify({ ...q, checks: runs, now }, null, 1) : [
    `${q.commits} commits in ${DAYS} days, ${q.commits ? percent(q.repairs / q.commits) : '0%'} repairs`,
    'hotspots (changed often, branching, repaired):', ...q.hot.slice(0, 8).map((x) => `  ${String(x.heat).padStart(4)}  ${x.path}  ${x.changes} changes, ${x.repairs} repairs, ${x.complexity} branches${x.tests.length ? '' : ', NO TEST NAMES IT'}`),
    ...(q.coupled.length ? ['change together, far apart:', ...q.coupled.slice(0, 5).map((p) => `  ${p.a} + ${p.b}  ${p.together} times, ${percent(p.share)}`)] : []),
    runs.runs ? `checks: ${runs.runs} full runs, first run of a branch passed ${percent(runs.first)}${runs.failed.length ? `; fails most: ${runs.failed.slice(0, 3).map(([n, k]) => `${n} (${k})`).join(', ')}` : ''}${runs.flaky.length ? `; CONTRADICTS ITSELF on equal code: ${runs.flaky.join(', ')}` : ''}; slowest: ${runs.slow[0]?.[0]} ${runs.slow[0]?.[1].toFixed(1)}s` : 'checks: no runs recorded yet',
    `trend ${trend(kept.findLast((k) => k.at !== now.at), now)}`,
  ].join('\n')
  save('quality', [...kept.filter((k) => k.at !== now.at), now].slice(-100))
  return text
})
