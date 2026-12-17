#!/usr/bin/env node
// Which checkouts of this repository are in work, and do they get in each other's way?
//   npm run -s parallel                          every pair: shared files and whether they merge
//   npm run -s parallel -- src/features/pacs     is somebody already changing these paths?
import { spawnSync } from 'node:child_process'
import { git, ROOT, isMain } from './lib.mjs'

/** [{path, branch, commit}] of the checkouts that still exist. */
export function worktrees(cwd = ROOT) {
  return git(['worktree', 'list', '--porcelain'], { cwd }).split('\n\n').filter((b) => b.trim() && !/^(prunable|bare)/m.test(b)).map((b) => ({
    path: b.match(/^worktree (.+)$/m)[1], commit: b.match(/^HEAD (\w+)$/m)?.[1], branch: b.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null,
  }))
}
const lines = (args, cwd) => git(['-c', 'core.quotePath=false', ...args], { cwd }).split('\n').filter(Boolean)
/** Files a checkout changed since it left main, committed or not. */
function changed(tree) {
  const dirty = lines(['status', '--porcelain', '--untracked-files=no', '--no-renames'], tree.path).map((l) => l.slice(3))
  // Uncommitted edits as a commit object: `stash create` writes no ref, no stash entry and nothing to the checkout.
  // A checkout git cannot snapshot (a merge in progress) gets no content: its pairs say "unknown", not "clean".
  const content = dirty.length ? git(['stash', 'create'], { cwd: tree.path, allowFail: true }).trim() || null : tree.commit
  return { ...tree, dirty, content, files: [...new Set([...lines(['diff', '--no-renames', '--name-only', 'origin/main...HEAD'], tree.path), ...dirty])] }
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
export function overview(cwd = ROOT) {
  const trees = worktrees(cwd).map(changed)
  const pairs = trees.flatMap((a, i) => trees.slice(i + 1).map((b) => {
    const shared = a.files.filter((f) => b.files.includes(f))
    return { a, b, shared, conflicts: !shared.length ? [] : a.content && b.content ? conflicts(a.content, b.content, cwd) : ['unknown: uncommitted edits could not be read (a merge in progress?)'] }
  }))
  return { trees, pairs }
}
export function claimed(paths, trees) {
  return trees.map((t) => ({ branch: t.branch, files: t.files.filter((f) => paths.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`))) })).filter((t) => t.files.length)
}
if (isMain(import.meta.url)) {
  const paths = process.argv.slice(2)
  const { trees, pairs } = overview()
  const some = (list) => `${list.slice(0, 6).join(', ')}${list.length > 6 ? `, ... ${list.length - 6} more` : ''}`
  const others = trees.filter((t) => t.path !== ROOT)
  if (paths.length) {
    const hit = claimed(paths, others)
    console.log(hit.length ? hit.map((t) => `${t.branch ?? '(detached)'} already changes ${some(t.files)}`).join('\n') : 'free: no other checkout changes these paths')
  } else {
    for (const t of trees) console.log(`${t.branch ?? '(detached)'}  ${t.files.length} files${t.dirty.length ? `, ${t.dirty.length} not committed` : ''}  ${t.path}`)
    for (const p of pairs.filter((x) => x.shared.length)) console.log(`${p.a.branch} + ${p.b.branch}: ${p.conflicts.length ? `CONFLICT in ${some(p.conflicts)}` : `both change ${some(p.shared)}; they merge cleanly (uncommitted edits included)`}`)
    if (!pairs.some((p) => p.shared.length)) console.log('no shared files')
  }
}
