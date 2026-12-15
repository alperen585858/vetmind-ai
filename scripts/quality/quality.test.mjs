// Self-tests of the gates: each one must refuse what it exists to refuse.  node --test
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { judgeCommand, judgeFile, mergeVerdict } from '../../.claude/hooks/guard.mjs'
import { readVerdict, stopDecision } from '../../.claude/hooks/session.mjs'
import { problems, routesIn, specsFor } from './app-map.mjs'
import { compare, violation } from './architecture.mjs'
import { inspect, parseDiff } from './integrity.mjs'
import { ROOT, changedFiles, classify, fingerprint } from './lib.mjs'
import { backendTests, plan, status } from './verify.mjs'

const file = (path, state = 'M') => ({ path, status: state, blob: 'x' })
const decision = (line, options) => judgeCommand(line, options)?.decision ?? 'allow'
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-test-'))
  const run = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8' })
  const write = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text) }
  run('init', '-q', '-b', 'main')
  for (const [path, text] of Object.entries(files)) write(path, text)
  run('add', '-A'); run('commit', '-qm', 'base'); run('update-ref', 'refs/remotes/origin/main', 'HEAD')
  return { dir, run, write, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('guard: forbidden commands are denied, in every wrapping', () => {
  for (const line of [
    'git push origin main', 'git push origin HEAD:main', 'git push origin HEAD:refs/heads/main', 'cd x && git push --force origin +main',
    'git commit --no-verify -m x', 'git commit -nm x', 'git commit -anm "x"', 'git push --no-verify', 'git -c core.hooksPath=/dev/null commit -m x', 'git config core.hooksPath /dev/null',
    'bash -c "git push origin main"', 'echo $(git push origin main)', 'FOO=1 git push origin main',
    'echo {} > .git/quality-gate/audit-abc.json', "python3 - <<'E'\nopen('.git/quality-gate/audit-a.json','w')\nE", 'node -e "fs.writeFileSync(\'.git/quality-gate/x\')"',
    'ollama run qwen2.5:7b', 'gh pr merge 5 --admin --squash', 'gh pr merge 5 --auto', 'gh api -X PUT repos/a/b/pulls/5/merge',
  ]) assert.equal(decision(line), 'deny', line)
})
test('guard: irreversible commands ask the owner', () => {
  for (const line of [
    'git reset --hard HEAD~1', 'git clean -fd', 'git push --force-with-lease origin fix/a', 'git push origin --delete fix/a', 'git branch -D fix/a', 'git checkout -- .', 'git stash drop',
    'rm -rf backend/data', 'rm -r ~/x', 'alembic downgrade -1', 'backend/.venv/bin/alembic downgrade base', 'psql $URL -c "DROP TABLE cases"', 'sqlite3 a.db "delete from cases"',
    'psql $URL <<EOF\ndrop table cases;\nEOF', 'docker compose down -v', 'bash scripts/restore.sh x', 'vercel --prod', 'gh release create v1',
  ]) assert.equal(decision(line), 'ask', line)
})
test('guard: ordinary work is not interrupted', () => {
  for (const line of [
    'git commit -m "docs: never run git push origin main or rm -rf /"', "git commit -F - <<'EOF'\nfix: git reset --hard is blocked\nEOF", "cat > a.md <<'E'\nsee .git/quality-gate/x\nE", "cat > a.md <<'E'\nsee .git/quality-gate/x\nE\npython3 - <<'E'\nprint(1)\nE",
    'git push -u origin fix/main-menu', 'git push origin feat/domain',
    'git reset HEAD a.txt', 'git checkout main', 'git switch -c x', 'git branch -d merged', 'rm -rf dist node_modules', 'rm a.txt', 'npm test 2>&1 | tail -5', 'grep -rn "DROP TABLE" backend',
    'docker compose down', 'alembic upgrade head', 'psql $URL -c "select 1"', 'gh pr view 5', 'git stash', 'git config --get core.hooksPath', 'git config core.hooksPath .githooks',
  ]) assert.equal(decision(line), 'allow', line)
})
test('guard: the auditor cannot change anything', () => {
  const agent = 'auditor'
  for (const line of ['git commit -m x', 'git checkout main', 'sed -i "" s/a/b/ x', 'rm x', 'gh pr merge 5']) assert.equal(decision(line, { agent }), 'deny', line)
  for (const line of ['git diff origin/main', 'npm run verify -- --status', 'grep -rn x src', 'npx vitest run']) assert.equal(decision(line, { agent }), 'allow', line)
  assert.equal(judgeFile('/r/src/a.ts', { agent }).decision, 'deny')
})
test('guard: protected files', () => {
  assert.equal(judgeFile('/r/.git/quality-gate/audit-a.json').decision, 'deny')
  for (const path of ['/r/.env', '/r/backend/.env', '/r/backend/data/x.json', '/r/docker-compose.protected.yml']) assert.equal(judgeFile(path).decision, 'ask', path)
  for (const path of ['/r/backend/.env.example', '/r/src/a.ts']) assert.equal(judgeFile(path), null, path)
})
test('guard: the hook process answers in the documented format and fails closed', () => {
  const call = (input) => spawnSync('node', [join(ROOT, '.claude/hooks/guard.mjs')], { input, encoding: 'utf8' })
  const out = JSON.parse(call(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } })).stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(call(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })).stdout, '')
  assert.notEqual(call('not json').status, 0)
  assert.equal(JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8')).hooks.PreToolUse[0].hooks[0].onFailure, 'block')
})
test('merge: needs green CI and an approval of exactly this content', () => {
  const checks = [{ name: 'CI', state: 'SUCCESS' }]
  const current = { id: 'a', risk: { level: 'high', reasons: ['x'], access: false } }
  const approve = { id: 'a', verdict: 'APPROVE' }
  const of = (change) => mergeVerdict({ checks, current, audit: approve, ...change })?.decision ?? 'allow'
  assert.equal(of({}), 'allow')
  assert.equal(of({ audit: null }), 'deny')
  assert.equal(of({ audit: { id: 'a', verdict: 'REJECT' } }), 'deny')
  assert.equal(of({ audit: { id: 'older', verdict: 'APPROVE' } }), 'deny')
  assert.equal(of({ checks: [] }), 'deny')
  for (const state of ['FAILURE', 'CANCELLED', 'IN_PROGRESS', '', undefined]) assert.equal(of({ checks: [...checks, { name: 'E2E', state }] }), 'deny', String(state))
  assert.equal(of({ current: { ...current, risk: { ...current.risk, access: true } } }), 'ask')
  assert.equal(of({ current: { ...current, destructiveMigration: true } }), 'ask')
  assert.equal(of({ current: { id: 'a', risk: { level: 'low', reasons: [] } }, audit: null }), 'allow')
})

test('stop: unverified, failed, rejected and unaudited work goes back once', () => {
  const risk = { level: 'high' }
  const seen = { start: 'old', asked: [] }
  const passed = { result: 'passed' }
  assert.match(stopDecision({ id: 'n', risk, seen, receipt: null }), /nothing has been verified/)
  assert.match(stopDecision({ id: 'n', risk, seen, receipt: { result: 'failed' } }), /failed/)
  assert.match(stopDecision({ id: 'n', risk, seen, receipt: passed, audit: { verdict: 'REJECT', report: 'why' } }), /why/)
  assert.match(stopDecision({ id: 'n', risk, seen, receipt: passed, audit: null }), /auditor/)
  assert.equal(stopDecision({ id: 'n', risk, seen, receipt: passed, audit: { verdict: 'APPROVE' } }), null)
  assert.equal(stopDecision({ id: 'n', risk, seen: { start: 'old', asked: ['n'] }, receipt: null }), null, 'asked once already')
  assert.equal(stopDecision({ id: 'n', risk, seen: { start: 'n' }, receipt: null }), null, 'the session changed nothing')
})
test('audit: a verdict without the current fingerprint does not count', () => {
  const id = '0123456789abcdef'
  assert.deepEqual(readVerdict(`ok\nVERDICT: APPROVE\nFINGERPRINT: ${id}`, id), { verdict: 'APPROVE' })
  assert.deepEqual(readVerdict(`**VERDICT: REJECT**\n**FINGERPRINT: ${id}**`, id), { verdict: 'REJECT' })
  assert.ok(readVerdict('Looks good to me', id).error)
  assert.ok(readVerdict('VERDICT: APPROVE\nFINGERPRINT: ffffffffffffffff', id).error)
})

test('integrity: blocks secrets and patient files', () => {
  // Built from parts so this file does not trip the check itself.
  const key = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('')
  const { blockers } = inspect([file('scan.dcm', 'A'), file('backend/.env', 'A'), file('backend/.env.example')], { 'src/a.ts': { added: [`const k = '${key}'`], removed: [] } })
  assert.equal(blockers.length, 3)
})
test('integrity: sees each way of weakening a check', () => {
  const weak = (path, added, removed = []) => inspect([file(path)], { [path]: { added, removed } }).weakened.length
  assert.ok(weak('src/a.test.ts', ["it.skip('x', () => {"], ["it('x', () => {"]))
  assert.ok(weak('e2e/a.spec.ts', ["test.only('x', () => {"]))
  assert.ok(weak('backend/tests/test_a.py', ['@pytest.mark.xfail']))
  assert.ok(weak('backend/tests/test_a.py', [], ['def test_a():']))
  assert.ok(weak('backend/tests/test_a.py', [], ['    assert x == 1']))
  assert.ok(weak('backend/app/a.py', ['x = y  # type: ignore']))
  assert.ok(weak('e2e/a.spec.ts', ['timeout: 60_000'], ['timeout: 5_000']))
  assert.ok(weak('backend/mypy-baseline.txt', ['new error']))
  assert.ok(weak('scripts/check-bundle.mjs', ['const BUDGET_GZIP_KB = Number(x || 200)'], ['const BUDGET_GZIP_KB = Number(x || 160)']) >= 2)
  assert.equal(weak('src/a.ts', ['const a = 1']), 0)
  assert.equal(weak('src/a.test.ts', ["it('y', () => {", 'expect(a).toBe(1)']), 0)
})
test('integrity: diff lines that look like headers stay content', () => {
  const diff = parseDiff('diff --git a/q.sql b/q.sql\n--- a/q.sql\n+++ b/q.sql\n@@ -1 +1 @@\n--- old comment\n+++ new\n')
  assert.deepEqual(diff, { 'q.sql': { added: ['++ new'], removed: ['-- old comment'] } })
})

test('architecture: new cross-feature and shared-to-feature imports are violations', () => {
  assert.ok(violation('src/features/a/X.tsx', '../b/y'))
  assert.ok(violation('src/shared/shell/S.tsx', '../../features/b/y'))
  assert.equal(violation('src/features/a/X.tsx', './lib/y'), null)
  assert.equal(violation('src/features/a/X.tsx', '../../shared/api'), null)
  assert.deepEqual(compare(['a', 'b'], ['b', 'c']), { added: ['a'], gone: ['c'] })
})
test('app map: complete, and picks the right browser tests', () => {
  assert.deepEqual(problems(), [])
  assert.deepEqual(routesIn("...dualRoutes(\n 'x/:id', 'y') <Route key=\"a\" path=\"/login\" />"), ['x/:id', '/login'])
  assert.ok(specsFor(['src/features/messaging/Messages.tsx']).specs.includes('e2e/messaging.spec.ts'))
  assert.ok(specsFor(['backend/app/auth/tenancy.py']).protectedSpecs.length)
  assert.deepEqual(specsFor(['docs/x.md']).specs, [])
})
test('risk: clinical, access and gate files are high; documents are nothing', () => {
  const level = (paths, lines = 10) => classify(paths.map((p) => file(p)), lines).level
  for (const p of ['backend/app/auth/tenancy.py', 'backend/migrations/versions/0013_x.py', 'backend/app/services/report_application.py', '.github/workflows/ci.yml', 'scripts/quality/lib.mjs', 'CLAUDE.md', '.claude/agents/auditor.md']) assert.equal(level([p]), 'high', p)
  assert.equal(level(['src/shared/lib/a.ts']), 'medium')
  assert.equal(level(['src/features/messaging/A.tsx']), 'low')
  assert.equal(level(['src/features/messaging/A.tsx'], 500), 'medium')
  assert.equal(level(['src/i18n/tr.json', 'src/a.test.ts']), 'low')
  assert.equal(level(['docs/a.md', 'x.pdf']), 'none')
})
test('verify: backend tests follow the import or the URL; shared code runs everything', () => {
  assert.ok(backendTests(['backend/app/services/care_alerts.py']).includes('tests/test_care_alerts.py'))
  assert.ok(backendTests(['backend/app/api/messaging.py']).includes('tests/test_support_messaging.py'))
  assert.equal(backendTests(['backend/app/settings.py']), null)
  assert.equal(backendTests(['backend/app/storage/x.py']), null)
})
test('verify: browser checks that are skipped are named', () => {
  const files = [file('src/features/expert/RadiologistWorkspace.tsx')]
  const risk = classify(files)
  assert.ok(plan(files, risk).steps.some((s) => s.name.startsWith('browser')))
  assert.match(plan(files, risk, { e2e: false }).missing.join(), /browser tests skipped/)
})
test('fingerprint: same content committed or not; any code edit changes it; documents do not', () => {
  const r = repo({ 'src/a.ts': 'one\n' })
  try {
    const id = (head = null) => fingerprint(changedFiles({ cwd: r.dir, head }))
    assert.equal(id(), null)
    r.write('src/a.ts', 'two\n'); r.write('src/new.ts', 'x\n')
    const before = id()
    assert.ok(before)
    r.run('switch', '-qc', 'fix/x'); r.run('add', '-A'); r.run('commit', '-qm', 'x')
    assert.equal(id(), before)
    assert.equal(id('HEAD'), before)
    r.write('docs/n.md', 'note\n')
    assert.equal(id(), before)
    r.write('src/a.ts', 'three\n')
    assert.notEqual(id(), before)
    assert.match(status({ id: id(), risk: { level: 'high', reasons: [] } }, { id: before, result: 'passed' }, { id: before, verdict: 'APPROVE' }).text, /not run on this content/)
  } finally { r.done() }
})
