#!/usr/bin/env node
// Which checkouts of this repository are in work, and do they get in each other's way?
//   node .ai-kit/parallel.mjs                 every pair: shared files and whether they merge
//   node .ai-kit/parallel.mjs src/orders      is somebody already changing these paths?
//   --json with either of them                the same for programs: one JSON value
import { spawnSync } from 'node:child_process'
import { ROOT, config, git, isMain } from './lib.mjs'

/** [{path, branch, commit}] of the checkouts that still exist. */
export function worktrees(cwd = ROOT) {
  return git(['worktree', 'list', '--porcelain'], { cwd }).split('\n\n').filter((b) => b.trim() && !/^(prunable|bare)/m.test(b)).map((b) => ({
    path: b.match(/^worktree (.+)$/m)[1], commit: b.match(/^HEAD (\w+)$/m)?.[1], branch: b.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null,
  }))
}
const lines = (args, cwd) => git(['-c', 'core.quotePath=false', ...args], { cwd }).split('\n').filter(Boolean)
/** Tracked files a checkout changed since it left the base, committed or not. */
function changed(tree, base) {
  const dirty = lines(['diff', '--no-renames', '--name-only', 'HEAD'], tree.path)
  // Uncommitted edits as a commit object: `stash create` writes no ref, no stash entry and nothing to the checkout.
  // A checkout git cannot snapshot (a merge in progress) gets no content: its pairs say "unknown", not "clean".
  const content = dirty.length ? git(['stash', 'create'], { cwd: tree.path, allowFail: true }).trim() || null : tree.commit
  return { ...tree, dirty, content, files: [...new Set([...lines(['diff', '--no-renames', '--name-only', `${base}...HEAD`], tree.path), ...dirty])] }
}
/** Files git cannot merge between two commits; it writes nothing to either checkout. */
export function conflicts(a, b, cwd = ROOT) {
  const run = spawnSync('git', ['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', a, b], { cwd, encoding: 'utf8' })
  if (run.status === 0) return []
  // 1 is a conflict, with the tree and then the files. It is also the answer to a commit git does not
  // know, with nothing printed. That, and an older git without this command, is unknown, not "clean".
  const [tree, ...files] = (run.stdout ?? '').split('\n').filter(Boolean)
  if (run.status === 1 && tree && files.length) return files
  return [`unknown: git merge-tree failed (${(run.stderr || '').trim().split('\n')[0] || 'no message'}); it needs git 2.38`]
}
export function overview(cwd = ROOT, base = config().base) {
  const trees = worktrees(cwd).map((t) => changed(t, base))
  const pairs = trees.flatMap((a, i) => trees.slice(i + 1).map((b) => {
    const shared = a.files.filter((f) => b.files.includes(f))
    return { a, b, shared, conflicts: !shared.length ? [] : a.content && b.content ? conflicts(a.content, b.content, cwd) : ['unknown: uncommitted edits could not be read (a merge in progress?)'] }
  }))
  return { trees, pairs }
}
export function claimed(paths, trees) {
  return trees.map((t) => ({ branch: t.branch, files: t.files.filter((f) => paths.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`))) })).filter((t) => t.files.length)
}
function main(args) {
  const json = args.includes('--json')
  const paths = args.filter((a) => a !== '--json')
  const { trees, pairs } = overview()
  const print = (value) => console.log(JSON.stringify({ version: 1, ...value }, null, 1))
  const name = (t) => t.branch ?? `(detached ${t.commit?.slice(0, 7)})`
  const some = (list) => `${list.slice(0, 6).join(', ')}${list.length > 6 ? `, ... ${list.length - 6} more` : ''}`
  if (paths.length) {
    const here = git(['rev-parse', '--show-toplevel']).trim()
    const hit = claimed(paths, trees.filter((t) => t.path !== here))
    if (json) return print({ claimed: hit })
    console.log(hit.length ? hit.map((t) => `${t.branch ?? '(detached)'} already changes ${some(t.files)}`).join('\n') : 'free: no other checkout changes these paths')
    return
  }
  if (json) {
    return print({
      checkouts: trees.map((t) => ({ branch: t.branch, path: t.path, files: t.files, uncommitted: t.dirty })),
      pairs: pairs.filter((p) => p.shared.length).map((p) => ({ a: p.a.path, b: p.b.path, shared: p.shared, conflicts: p.conflicts })),
    })
  }
  for (const t of trees) console.log(`${name(t)}  ${t.files.length} files${t.dirty.length ? `, ${t.dirty.length} not committed` : ''}  ${t.path}`)
  for (const p of pairs.filter((x) => x.shared.length)) console.log(`${name(p.a)} + ${name(p.b)}: ${p.conflicts.length ? `CONFLICT in ${some(p.conflicts)}` : `both change ${some(p.shared)}; the commits merge cleanly`}`)
  if (!pairs.some((p) => p.shared.length)) console.log('no shared files')
}
if (isMain(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(`parallel: ${error.message}`); process.exit(1) }
}
