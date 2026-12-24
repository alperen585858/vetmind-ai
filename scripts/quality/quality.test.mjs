// Self-tests of the gates: each one must refuse what it exists to refuse.  node --test
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { judgeCommand, judgeFile, judgeLookup, judgeRead, mergeVerdict } from '../../.claude/hooks/guard.mjs'
import { batchNotes, brief, coverage, heldElsewhere, namedFirst, readVerdict, stopDecision } from '../../.claude/hooks/session.mjs'
import { choosePorts, isFree } from '../e2e-ports.mjs'
import { problems, routesIn, specsFor } from './app-map.mjs'
import { compare, violation } from './architecture.mjs'
import { endpoints, endpointsNamed, globPattern, run as docs } from './docs.mjs'
import { inspect, parseDiff } from './integrity.mjs'
import { ROOT, changedFiles, checkoutOf, classify, fingerprint, readState } from './lib.mjs'
import { claimed, conflicts, overview } from './parallel.mjs'
import { keyLines, outline, report, sections } from './where.mjs'
import { auditList, backendTests, keepsReceipt, plan, protectedE2eEnv, quickSteps, rulesFor, status } from './verify.mjs'

const file = (path, state = 'M') => ({ path, status: state, blob: 'x' })
const decision = (line, options) => judgeCommand(line, { branch: () => 'fix/a', ...options })?.decision ?? 'allow'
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
    'ollama run qwen2.5:7b', 'gh pr merge 5 --admin --squash', 'gh pr merge 5 --auto', 'gh pr merge feature-x', 'gh pr merge', 'gh pr merge -R other/repo 5', 'gh pr merge 5 --repo other/repo', 'gh pr merge feature-x -b 5', 'gh -R o/r pr merge 5', 'gh --repo o/r pr merge 5 --merge', 'gh --repo=o/r pr merge 5', 'gh pr -R o/r merge 5', 'gh --hostname github.com pr merge x', 'gh -R o/r api -X PUT repos/a/b/pulls/5/merge', 'gh api graphql -f query="mutation{mergePullRequest(input:{})}"', 'git push --all origin', 'git push --mirror origin', 'gh api -X PUT repos/a/b/pulls/5/merge',
  ]) assert.equal(decision(line), 'deny', line)
})
test('guard: irreversible commands ask the owner', () => {
  for (const line of [
    'git reset --hard HEAD~1', 'git clean -fd', 'git push --force-with-lease origin fix/a', 'git push origin --delete fix/a', 'git branch -D fix/a', 'git checkout -- .', 'git checkout -- src', 'git restore src', 'git switch -f main', 'docker-compose down -v', 'find . -name x -exec rm -rf {} +', 'rm -rf node_modules/../src', 'git stash drop',
    'rm -rf backend/data', 'rm -r ~/x', 'alembic downgrade -1', 'backend/.venv/bin/alembic downgrade base', 'psql $URL -c "DROP TABLE cases"', 'sqlite3 a.db "delete from cases"',
    'psql $URL <<EOF\ndrop table cases;\nEOF', 'docker compose down -v', 'bash scripts/restore.sh x', 'vercel --prod', 'gh release create v1', 'gh -R o/r release create v1', 'gh -R o/r repo delete x',
  ]) assert.equal(decision(line), 'ask', line)
})
test('ai-kit: a run starts with the owner, stays in its limits and goes on', () => {
  const r = repo({ 'package.json': '{}', 'src/features/pacs/a.ts': 'export const a = 1\n', 'src/features/expert/b.ts': 'export const b = 1\n', 'backend/app/c.py': 'x = 1\n' })
  try {
    for (const part of ['.ai-kit', '.claude/hooks', 'scripts/quality']) cpSync(join(ROOT, part), join(r.dir, part), { recursive: true })
    r.run('add', '-A'); r.run('commit', '-qm', 'kit'); r.run('update-ref', 'refs/remotes/origin/main', 'HEAD'); r.run('switch', '-qc', 'auto/x')
    const { CLAUDECODE, ...person } = process.env
    const hook = (mode, input) => {
      const out = execFileSync('node', [join(r.dir, '.claude/hooks/ai-kit.mjs'), mode], { input: JSON.stringify({ session_id: 's1', cwd: r.dir, ...input }), encoding: 'utf8' })
      return out ? JSON.parse(out) : null
    }
    const bash = (command) => hook('guard', { tool_name: 'Bash', tool_input: { command } })?.hookSpecificOutput.permissionDecision ?? 'allow'
    const edit = (path) => hook('guard', { tool_name: 'Edit', tool_input: { file_path: join(r.dir, path) } })?.hookSpecificOutput.permissionDecision ?? 'allow'
    const start = 'node .ai-kit/autopilot.mjs start --mode autonomous'
    for (const line of [start, 'cd .ai-kit && node autopilot.mjs start', `bash -c "${start}"`, 'node .ai-kit/evolve.mjs activate x', 'node .ai-kit/discover.mjs accept x']) assert.equal(bash(line), 'ask', line)
    for (const line of [`CLAUDECODE= ${start}`, `env -u CLAUDECODE ${start}`]) assert.equal(bash(line), 'deny', line)
    for (const line of ['node .ai-kit/discover.mjs look', 'git push -u origin fix/a', 'npm run verify', 'sed -n 1,5p .ai-kit/autopilot.mjs']) assert.equal(bash(line), 'allow', line)
    execFileSync('node', ['.ai-kit/memory.mjs', 'add', 'Keep the list short', '--when', 'src/**', '--why', 'long lists were not read'], { cwd: r.dir, env: person })
    r.write('src/features/pacs/a.ts', 'export const a = 2\n')
    assert.match(hook('start', {})?.hookSpecificOutput.additionalContext ?? '', /Keep the list short/, 'a lesson about a changed file reaches the session')
    r.write('src/features/pacs/a.ts', 'export const a = 1\n')
    assert.equal(hook('stop', {}), null, 'no run, nothing to go on with')
    execFileSync('node', ['.ai-kit/autopilot.mjs', 'start', '--mode', 'autonomous'], { cwd: r.dir, env: person })
    assert.equal(edit('backend/app/c.py'), 'allow', 'a session that has not joined the run is not limited by it')
    assert.equal(bash('node .ai-kit/autopilot.mjs next'), 'allow')
    assert.equal(edit('src/features/pacs/a.ts'), 'allow')
    const agent = (type) => hook('guard', { tool_name: 'Agent', tool_input: { subagent_type: type, prompt: 'x' } })?.hookSpecificOutput.permissionDecision ?? 'allow'
    assert.equal(agent('general-purpose'), 'deny', 'in a run, an agent that can change files needs a step of the plan')
    assert.equal(agent('Explore'), 'allow')
    for (const path of ['backend/app/c.py', 'src/features/expert/b.ts', '.ai-kit/config.json', '.claude/settings.json', 'package.json']) assert.equal(edit(path), 'deny', path)
    for (const line of ['git push', 'gh pr merge 5', 'npm install left-pad', start]) assert.equal(bash(line), 'deny', line)
    assert.equal(hook('stop', {})?.decision, 'block', 'an open run goes on')
    assert.equal(hook('stop', {}), null, 'the same state twice: it may stop')
  } finally { r.done() }
})
test('guard: ordinary work is not interrupted', () => {
  assert.equal(judgeFile('/x/.ai-kit/config.json').decision, 'ask')
  for (const line of [
    'git commit -m "docs: never run git push origin main or rm -rf /"', "git commit -F - <<'EOF'\nfix: git reset --hard is blocked\nEOF", "cat > a.md <<'E'\nsee .git/quality-gate/x\nE", "cat > a.md <<'E'\nsee .git/quality-gate/x\nE\npython3 - <<'E'\nprint(1)\nE",
    'git push -u origin fix/main-menu', 'git push origin feat/domain',
    'git reset HEAD a.txt', 'git checkout main', 'git switch -c x', 'git branch -d merged', 'rm -rf dist node_modules', 'rm a.txt', 'npm test 2>&1 | tail -5', 'grep -rn "DROP TABLE" backend',
    'docker compose down', 'alembic upgrade head', 'psql $URL -c "select 1"', 'gh pr view 5', 'gh -R o/r pr view 5', 'gh pr list --search merge', 'gh release list', 'git stash', 'grep -r quality-gate docs', 'git commit -m "ci: quality-gates job"', 'ls .git/quality-gate/', 'git restore src/a.ts', 'git restore --staged src', 'git push', 'git push origin HEAD', 'git config --get core.hooksPath', 'git config core.hooksPath .githooks',
  ]) assert.equal(decision(line), 'allow', line)
})
test('guard: the auditor cannot change anything', () => {
  const agent = 'auditor'
  for (const line of ['git commit -m x', 'git checkout main', 'sed -i "" s/a/b/ x', 'rm x', 'gh pr merge 5']) assert.equal(decision(line, { agent }), 'deny', line)
  for (const line of ['git diff origin/main', 'npm run verify -- --status', 'grep -rn x src', 'npx vitest run']) assert.equal(decision(line, { agent }), 'allow', line)
  for (const line of ['git -C x status', 'git -c k=v diff']) assert.equal(decision(line, { agent }), 'allow', line)
  assert.equal(decision('git -C x commit -m y', { agent }), 'deny')
  assert.equal(judgeFile('/r/src/a.ts', { agent }).decision, 'deny')
})
test('guard: the lookup agent reads tracked code and nothing else', () => {
  const agent = 'Explore'
  for (const line of [
    // writes and runs
    'uniq a b', 'sort a -o b', 'sed -i "" s/a/b/ x', 'sed -n "w out" a', 'echo x > a', 'echo x >a', 'cat a 2>b', 'echo "$(cat a > b)"', 'tee a', 'cp a b', 'rm a', 'touch a', 'find . -delete', 'awk 1 a', 'git log | tee a', 'git log | xargs rm',
    'python3 -c "1"', 'node -e "1"', 'node scripts/quality/verify.mjs', 'node x/scripts/quality/where.mjs', 'npm test', 'npm run verify', 'bash -c "git log"', 'curl https://x.y', 'gh pr merge 5', 'env git log', 'GIT_EXTERNAL_DIFF=x git diff',
    'git checkout main', 'git commit -m x', 'git branch x', 'git config a b', 'git -c core.pager=x log', 'git -C /x log', 'git diff --output=a', 'git diff --outp=a', 'git log --ext-diff', 'git grep -Ovi x', 'git grep --open-files-in-pager=x y', 'git show --textconv x',
    // private files
    'cat backend/.env', 'cat .e?v', 'cat .en[v]', 'cat backend/./data/x', 'cat backend//data/x', 'cd backend && cat data/x', 'cd backend; cat data/a', 'cat backe*/data/x', 'f=.env; cat $f', 'grep x .env*', 'grep x *', 'cat backend/eval/VRM/a', 'grep -rn x backend', 'rg -uu x', 'head .env', 'head -5 .e?v', 'tail backend/data/x', 'wc -l backups/a',
    'git diff /dev/null backend/.env', 'git diff ../x backend/.env', 'git diff ~/x backend/.env', 'git diff --no-index a backend/.env', 'git diff --no-ind a b', 'cd /tmp && git diff a b', 'cd backend && git diff a b', 'git grep --untracked x', 'git grep --no-exclude-standard x', 'git blame --contents backend/.env a', 'git ls-files -o', 'git ls-files --others', 'git diff {/dev/null,backend/.env}', 'git diff /dev/nul* backend/.env', 'git diff \\/dev/null backend/.env', 'git diff "/dev/null" backend/.env', 'git log\nrm a', 'git log & rm a',
    'echo "/dev/null backend/.env" | xargs git diff', 'git log | command git diff', 'sudo git log', 'git blame --cont backend/.env a', 'git blame -S backend/.env a', 'git ls-files --oth', 'git ls-files --ign', 'git status -uall', 'git diff --orderfile=.env', 'git constructor', 'head 5', 'git grep -nOless x', 'git grep -f backend/.env src', 'git grep -nf backend/.env', 'git grep --file=backend/.env', 'git blame --ignore-revs-file=backend/.env a', 'git status --pathspec-from-file=backend/.env', 'git diff "--output=a"', 'head ".env"', 'git grep "a\\" > b "', 'git grep "a\\\\" > b', 'git grep "\\$(rm a)"',
  ]) assert.equal(decision(line, { agent }), 'deny', line)
  for (const line of [
    `cd ${ROOT.replaceAll('\\', '/')}; node scripts/quality/where.mjs "pacs" | cut -c1-220 | head -90; echo ======`, 'npm run -s where -- pacs', `node ${ROOT.replaceAll('\\', '/')}/scripts/quality/where.mjs "Gelen Tetkikler"`, 'git grep -n "a > b" -- src', 'git grep -nE "@router\\.(get|post)\\(" -- backend/app', "git grep -nE 'def (a|b)\\(' -- backend | head -40", 'git log --oneline -5', 'git log --oneline main...HEAD -- src', 'git show HEAD:src/App.tsx | head -50', 'git diff origin/main...HEAD --stat', 'git ls-files "src/**/pacs*" 2>/dev/null | wc -l', 'git --no-pager log -3', 'git log -L 10,20:src/App.tsx', 'git log -S "foo" --oneline', 'git grep -n -A 3 x', 'git diff --name-only main', 'git grep -c x 2>&1 | tail -5',
  ]) assert.equal(decision(line, { agent }), 'allow', line)
  assert.equal(judgeFile('/r/src/a.ts', { agent }).decision, 'deny')

  const r = repo({ 'src/a.ts': 'x', 'backend/.env.example': 'x', 'backend/app/data.py': 'x' })
  try {
    for (const path of ['backend/.env', 'backend/data/a.json', 'backend/eval/vrm/a', 'backups/a']) r.write(path, 'private')
    symlinkSync(join(r.dir, 'backend/data'), join(r.dir, 'src/link'), 'junction')
    // macOS keeps temporary folders behind a symlink, which once hid a path that Linux let through.
    const root = realpathSync(r.dir)
    const read = (path, options) => judgeRead(path, { agent, root, ...options })?.decision ?? 'allow'
    for (const path of ['backend/.env', 'backend/.env.local', 'backend/data/a.json', 'backend/data', 'backend/./data/a.json', 'backend//data/a.json', 'src/../backend/data/a.json', 'backend/eval/VRM/a', 'backups/a', 'src/link/a.json', '.git/config', 'docker-compose.protected.yml', 'a.dcm', '/etc/hosts', '../x', '~/.ssh/id_rsa', '.claude/worktrees/w/backend/data/a.json', '.claude/worktrees/w/backups/a', '.claude/worktrees/w/.git']) {
      assert.equal(read(path), 'deny', path)
      assert.equal(judgeRead(path), null, 'unchanged for the main agent')
    }
    assert.equal(read('data/a.json', { cwd: join(r.dir, 'backend') }), 'deny')
    for (const path of ['src/a.ts', 'backend/.env.example', 'backend/app/data.py', join(r.dir, 'src/a.ts')]) assert.equal(read(path), 'allow', path)
  } finally { r.done() }

  // The process, with each tool as the app sends it.
  const hook = (tool_name, tool_input, agent_type) => {
    const out = spawnSync('node', [join(ROOT, '.claude/hooks/guard.mjs')], { input: JSON.stringify({ agent_type, tool_name, tool_input, cwd: ROOT }), encoding: 'utf8' })
    assert.equal(out.status, 0, out.stderr)
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput.permissionDecision : 'allow'
  }
  for (const [tool, input] of [['Read', { file_path: 'backend/.env' }], ['Grep', { pattern: 'x', path: 'backend/data' }], ['Grep', { pattern: 'x', glob: '*.json' }], ['Glob', { pattern: 'backend/data/*' }]]) {
    assert.equal(hook(tool, input, agent), 'deny', tool)
    assert.equal(hook(tool, input), 'allow', 'unchanged for the main agent')
    assert.equal(hook(tool, input, 'auditor'), 'allow', 'unchanged for the auditor')
  }
  assert.equal(hook('Read', { file_path: 'src/App.tsx' }, agent), 'allow')
  assert.equal(hook('Read', undefined), 'allow', 'a broken input must not stop all reading')
  assert.equal(hook('Read', undefined, agent), 'deny')
  const entries = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8')).hooks.PreToolUse
  assert.deepEqual(entries.map((e) => [e.matcher, e.hooks[0].onFailure]), [['Bash|Edit|Write|NotebookEdit', 'block'], ['Bash|Monitor|Edit|Write|NotebookEdit', 'block'], ['Agent|Task', undefined], ['Read|Grep|Glob', undefined]])
})
test('guard: from main, a bare push is a push to main', () => {
  for (const line of ['git push', 'git push origin', 'git push origin HEAD']) assert.equal(decision(line, { branch: () => 'main' }), 'deny', line)
  assert.equal(decision('git push origin fix/a', { branch: () => 'main' }), 'allow')
})
test('guard: protected files', () => {
  assert.equal(judgeFile('/r/.git/quality-gate/audit-a.json').decision, 'deny')
  for (const path of ['/r/.env', '/r/backend/.env', '/r/backend/data/x.json', '/r/docker-compose.protected.yml']) assert.equal(judgeFile(path).decision, 'ask', path)
  for (const path of ['/r/backend/.env.example', '/r/src/a.ts']) assert.equal(judgeFile(path), null, path)
})
test('guard: the lookup agent may cd into the project however Windows spells it', () => {
  const root = 'C:\\Users\\x\\repo'
  for (const dir of ['C:/Users/x/repo', 'c:/users/x/repo/', '/c/Users/x/repo']) {
    assert.equal(judgeLookup(`cd ${dir}; git log -3`, root), null, dir)
    assert.equal(judgeLookup(`node ${dir.replace(/\/$/, '')}/scripts/quality/where.mjs pacs`, root), null, dir)
  }
  for (const dir of ['C:/Users/x/other', '/d/Users/x/repo', 'C:/Users/x/repo/backend']) assert.notEqual(judgeLookup(`cd ${dir}; git log -3`, root), null, dir)
  assert.equal(judgeLookup('cd /r; git log -3', '/r'), null)
})
test('guard: the hook process answers in the documented format and fails closed', () => {
  const call = (input) => spawnSync('node', [join(ROOT, '.claude/hooks/guard.mjs')], { input, encoding: 'utf8' })
  const out = JSON.parse(call(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } })).stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(call(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })).stdout, '')
  const link = join(mkdtempSync(join(tmpdir(), 'gate-link-')), 'project')
  symlinkSync(ROOT, link, 'junction') // a junction needs no admin right on Windows; ignored elsewhere
  const viaLink = spawnSync('node', [join(link, '.claude/hooks/guard.mjs')], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }), encoding: 'utf8' })
  assert.match(viaLink.stdout, /deny/, 'a symlinked project folder is guarded too')
  for (const broken of ['not json', '{}', '{"tool_name":"Bash"}']) assert.equal(call(broken).status, 2, broken)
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

test('audit: an approval names every changed file, and what was left out stays visible', () => {
  const paths = ['src/a.ts', 'backend/app/b c.py', 'e2e/c.spec.ts']
  const report = '- FILE: `src/a.ts` - reviewed\r\n**FILE: backend/app/b c.py — reviewed**\nFILE: e2e/c.spec.ts - not reviewed: generated'
  assert.deepEqual(coverage(report, paths), { missing: [], skipped: ['e2e/c.spec.ts - not reviewed: generated'] })
  assert.deepEqual(coverage('FILE: src/a.ts - not reviewed:\nFILE: e2e/c.spec.ts\nI read backend/app/b c.py', paths).missing, paths, 'no reason, no state, or only mentioned')
  assert.deepEqual(coverage('', paths).missing, paths)
  const risk = { level: 'high', reasons: ['x'] }
  assert.match(status({ id: 'n', risk }, null, { id: 'n', verdict: 'APPROVE', skipped: ['a.ts - not reviewed: big'] }).text, /NOT REVIEWED: a\.ts/)
  assert.doesNotMatch(status({ id: 'n', risk }, null, { id: 'n', verdict: 'APPROVE' }).text, /NOT REVIEWED/, 'filed before this rule')
})
test('audit: the rules of the changed areas are named', () => {
  assert.deepEqual(rulesFor(['backend/app/api/cases.py']), ['.claude/rules/backend.md'])
  assert.deepEqual(rulesFor(['src/shared/lib/a.test.ts']), ['.claude/rules/frontend.md', '.claude/rules/tests.md'])
  assert.deepEqual(rulesFor(['README.md']), [])
  assert.deepEqual(auditList([file('README.md'), file('backend/app/api/cases.py'), file('src/gone.ts', 'D')]), ['RULES: .claude/rules/backend.md', 'RULES: .claude/rules/frontend.md', 'FILE: backend/app/api/cases.py', 'FILE: src/gone.ts'])
})

test('integrity: blocks secrets and patient files', () => {
  // Built from parts so this file does not trip the check itself.
  const key = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('')
  const { blockers } = inspect([file('scan.dcm', 'A'), file('backend/.env', 'A'), file('backend/.env.example')], { 'src/a.ts': { added: [`const k = '${key}'`], removed: [] } })
  assert.equal(blockers.length, 3)
})
test('integrity: knows the keys of the services around the project, and leaves ordinary text alone', () => {
  const blocked = (line) => inspect([], { 'src/a.ts': { added: [line], removed: [] } }).blockers.length
  // Built from parts so this file does not trip the check itself.
  const tail = 'a1B2c3D4e5'.repeat(4)
  for (const start of ['xo' + 'xb-', 'xo' + 'xp-', 'xa' + 'pp-1-', 'h' + 'f_', 'ts' + 'key-auth-', 'github' + '_pat_']) assert.equal(blocked(`token = "${start}${tail}"`), 1, start)
  const hook = 'hooks.slack' + '.com/services/'
  assert.equal(blocked(`url: https://${hook}T0A1B2C3D/B0A1B2C3D/${tail}`), 1, 'Slack webhook')
  assert.equal(blocked(`url: https://${hook}...`), 0, 'a webhook address without its key')
  for (const line of ['hf_model_id = "org/name"', 'const hf_tokenizer_configuration_file_name = 1', 'docs: xoxb-..., tskey-auth-..., hf_...', 'tskey-auth-<your-key>']) assert.equal(blocked(line), 0, line)
})
test('integrity: sees each way of weakening a check', () => {
  const weak = (path, added, removed = []) => inspect([file(path)], { [path]: { added, removed } }).weakened.length
  assert.ok(weak('src/a.test.ts', ["it.skip('x', () => {"], ["it('x', () => {"]))
  assert.ok(weak('e2e/a.spec.ts', ["test.only('x', () => {"]))
  assert.ok(weak('backend/tests/test_a.py', ['@pytest.mark.xfail']))
  assert.ok(weak('backend/tests/test_a.py', [], ['def test_a():']))
  assert.equal(weak('backend/tests/test_a.py', ['        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run")']), 0)
  assert.match(inspect([], { 'backend/tests/test_a.py': { added: [], removed: ['    assert x == 1'] } }).notes.join(), /fewer assertion/)
  const noted = inspect([file('backend/app/a.py')], { 'backend/app/a.py': { added: ['x = y  # type: ignore'], removed: [] }, '.github/workflows/ci.yml': { added: ['a'], removed: [] } })
  assert.equal(noted.notes.length, 2)
  assert.equal(noted.weakened.length, 0, 'shown to the reviewer, does not stop CI')
  assert.ok(weak('e2e/a.spec.ts', ['timeout: 60_000'], ['timeout: 5_000']))
  assert.ok(weak('backend/mypy-baseline.txt', ['new error']))
  // The coverage floor may move from pytest-cov to `coverage report`: same floor, either spelling.
  const ci = '.github/workflows/ci.yml'
  assert.equal(weak(ci, ['python -m coverage report --fail-under=85'], ['pytest --cov=app --cov-fail-under=85']), 0)
  assert.ok(weak(ci, ['python -m coverage report --fail-under=80'], ['pytest --cov=app --cov-fail-under=85']))
  assert.ok(weak(ci, ['python -m coverage report'], ['pytest --cov=app --cov-fail-under=85']))
  assert.ok(weak('scripts/check-bundle.mjs', ['const BUDGET_GZIP_KB = Number(x || 200)'], ['const BUDGET_GZIP_KB = Number(x || 160)']))
  assert.equal(weak('src/a.ts', ['const a = 1']), 0)
  assert.equal(weak('src/a.test.ts', ["it('y', () => {", 'expect(a).toBe(1)']), 0)
})
test('bundle budget: the room left is shown in bytes, one byte over fails', () => {
  const { dir, write, done } = repo({ 'index.html': '<script type="module" src="/assets/index-a.js"></script><link rel="modulepreload" href="/assets/b.js">' })
  write('assets/index-a.js', 'console.log("entry")\n')
  write('assets/b.js', 'export const b = 1\n')
  const size = ['assets/index-a.js', 'assets/b.js'].reduce((sum, f) => sum + gzipSync(readFileSync(join(dir, f))).length, 0)
  const check = (bytes) => spawnSync('node', [join(ROOT, 'scripts/check-bundle.mjs'), dir], { encoding: 'utf8', env: { ...process.env, VETMIND_FIRST_LOAD_BUDGET_KB: String(bytes / 1024) } })
  const [roomy, full, over] = [check(size + 67), check(size), check(size - 1)]
  done()
  assert.equal(roomy.status, 0)
  assert.match(roomy.stdout, new RegExp(`first load: ${size} bytes gzip .*budget ${size + 67} bytes.*, 67 bytes left`))
  assert.equal(full.status, 0)
  assert.match(full.stdout, /, 0 bytes left/)
  assert.equal(over.status, 1)
  assert.match(over.stdout, /, 1 bytes over/)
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
  for (const p of ['backend/app/auth/tenancy.py', 'backend/migrations/versions/0013_x.py', 'backend/app/services/repository.py', 'backend/app/api/patients.py', 'backend/docker-compose.yml', 'backend/app/services/report_application.py', '.github/workflows/ci.yml', 'scripts/quality/lib.mjs', 'CLAUDE.md', '.claude/agents/auditor.md']) assert.equal(level([p]), 'high', p)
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
test('verify: the backend tests run in parts, by a script that counts as a gate', () => {
  const files = [file('backend/app/storage/x.py')]
  const step = plan(files, classify(files)).steps.find((s) => s.name === 'pytest (all)')
  assert.deepEqual(step.args, ['scripts/parallel_tests.py'])
  for (const path of ['backend/scripts/parallel_tests.py', 'backend/scripts/test_shard.py']) assert.equal(classify([file(path)]).level, 'high', path)
})
test('verify: browser checks that are skipped are named', () => {
  const files = [file('src/features/expert/RadiologistWorkspace.tsx')]
  const risk = classify(files)
  assert.ok(plan(files, risk).steps.some((s) => s.name.startsWith('browser')))
  assert.match(plan(files, risk, { e2e: false }).missing.join(), /browser tests skipped/)
})
test('verify: files no local check can prove are named, in the status too', () => {
  const files = [file('docker-compose.yml')]
  const { missing } = plan(files, classify(files))
  assert.match(missing.join(), /docker-compose\.yml/)
  assert.match(status({ id: 'a', risk: classify(files) }, { id: 'a', result: 'passed', notRun: missing }, null).text, /NOT RUN: .*docker-compose/)
})
test('quick: lets a batch continue, and is never taken for verified', () => {
  const risk = { level: 'high', reasons: ['x'] }
  const quick = { id: 'n', result: 'quick', quick: true }
  assert.equal(stopDecision({ id: 'n', risk, seen: { start: 'old' }, receipt: quick }), null)
  assert.match(stopDecision({ id: 'n', risk, seen: { start: 'old' }, receipt: { result: 'failed', quick: true } }), /failed/)
  assert.equal(status({ id: 'n', risk }, quick, null).verified, false)
  assert.equal(mergeVerdict({ checks: [{ name: 'CI', state: 'SUCCESS' }], current: { id: 'n', risk }, audit: null }).decision, 'deny')
  for (const result of ['failed', 'passed', 'partial']) assert.equal(keepsReceipt({ result, quick: false }), true, result)
  assert.equal(keepsReceipt({ result: 'failed' }), true, 'a receipt from before quick runs existed')
  for (const old of [null, quick]) assert.equal(keepsReceipt(old), false)
  const files = [file('src/shared/ui/Button.tsx'), file('src/shared/lib/a.test.ts'), file('backend/app/api/cases.py'), file('backend/tests/test_api.py'), file('backend/tests/test_gone.py', 'D')]
  const names = quickSteps(files, plan(files, risk).steps).map((s) => s.name)
  assert.deepEqual(names, ['architecture', 'app map', 'documentation', 'typecheck', 'ruff', 'mypy', 'vitest (1 changed)', 'pytest (1 changed)'])
})
test('session hook, as a process: unverified work returns once, then the verdict is filed', () => {
  const r = repo({ 'src/features/expert/a.ts': 'one\n' })
  try {
    for (const path of ['scripts/quality/lib.mjs', 'scripts/quality/parallel.mjs', '.claude/hooks/session.mjs']) r.write(path, readFileSync(join(ROOT, path), 'utf8'))
    r.run('add', '-A'); r.run('commit', '-qm', 'gates'); r.run('update-ref', 'refs/remotes/origin/main', 'HEAD')
    let said = ''
    const hook = (event, extra = {}) => {
      const out = spawnSync('node', [join(r.dir, '.claude/hooks/session.mjs'), event], { input: JSON.stringify({ session_id: 's1', ...extra }), encoding: 'utf8' })
      assert.equal(out.status, 0, out.stderr)
      said = out.stdout
      return out.stdout ? JSON.parse(out.stdout).decision : null
    }
    const id = () => fingerprint(changedFiles({ cwd: r.dir }))
    const stored = (name) => JSON.parse(readFileSync(join(r.dir, '.git/quality-gate', `${name}-${id()}.json`), 'utf8'))
    hook('start')
    assert.equal(hook('stop'), null, 'nothing changed')
    r.write('src/features/expert/a.ts', 'two\n')
    assert.equal(hook('stop'), 'block')
    assert.equal(hook('stop'), null, 'only once')
    assert.equal(hook('audit', { last_assistant_message: 'All good' }), 'block', 'no verdict given')
    hook('audit', { last_assistant_message: `bad\nVERDICT: REJECT\nFINGERPRINT: ${id()}` })
    assert.equal(stored('audit').verdict, 'REJECT')
    assert.equal(hook('audit', { last_assistant_message: `fine\nVERDICT: APPROVE\nFINGERPRINT: ${id()}` }), 'block', 'approved without naming the file')
    assert.equal(stored('audit').verdict, 'REJECT', 'the earlier verdict stands')
    hook('audit', { last_assistant_message: `fine\nFILE: src/features/expert/a.ts - reviewed\nVERDICT: APPROVE\nFINGERPRINT: ${id()}` })
    assert.equal(stored('audit').verdict, 'APPROVE')
    // The desktop app: the report is in a SubagentHandback call, the last message has no verdict.
    const row = (...content) => JSON.stringify({ type: 'assistant', message: { content } })
    const handback = (verdict) => row({ type: 'tool_use', name: 'SubagentHandback', input: { message: `FILE: src/features/expert/a.ts - reviewed\nVERDICT: ${verdict}\nFINGERPRINT: ${id()}` } })
    const transcript = join(r.dir, '.git', 'agent.jsonl')
    const tree = `${r.dir}-tree`
    try {
      r.run('worktree', 'add', '-q', '-b', 'feat/other', tree)
      writeFileSync(join(tree, 'src/features/expert/a.ts'), 'in the other checkout\n')
      const there = fingerprint(changedFiles({ cwd: tree }))
      assert.notEqual(there, id())
      hook('audit', { last_assistant_message: `ok\nFILE: src/features/expert/a.ts - reviewed\nVERDICT: APPROVE\nFINGERPRINT: ${there}` })
      assert.equal(readState(`audit-${there}`, r.dir).verdict, 'APPROVE')
      // From a clean main, and with a checkout git cannot read: the verdict is still filed (issue 486).
      const broken = `${r.dir}-broken`
      try {
        r.run('worktree', 'add', '-q', '-b', 'feat/broken', broken)
        rmSync(join(broken, '.git')) // hidden on Windows, where a hidden file cannot be overwritten
        writeFileSync(join(broken, '.git'), 'gitdir: /nowhere\n')
        writeFileSync(join(tree, 'src/features/expert/a.ts'), 'a second review\n')
        const second = fingerprint(changedFiles({ cwd: tree }))
        r.write('src/features/expert/a.ts', 'one\n')
        assert.equal(id(), null, 'the session itself has no changes')
        assert.equal(hook('audit', { last_assistant_message: `ok\nVERDICT: APPROVE\nFINGERPRINT: ${second}` }), 'block', 'the files of the other checkout count, not those of the session')
        assert.match(said, /src\/features\/expert\/a\.ts/, 'the missing file is named')
        assert.equal(readState(`audit-${second}`, r.dir), null)
        assert.equal(hook('audit', { last_assistant_message: `ok\nFILE: src/features/expert/a.ts - reviewed\nVERDICT: APPROVE\nFINGERPRINT: ${second}` }), null)
        assert.equal(readState(`audit-${second}`, r.dir).verdict, 'APPROVE')
        assert.equal(hook('audit', { last_assistant_message: 'ok\nVERDICT: APPROVE\nFINGERPRINT: 0123456789abcdef' }), 'block', 'said, not dropped')
        assert.equal(readState('audit-0123456789abcdef', r.dir), null)
        assert.equal(hook('audit', { last_assistant_message: 'ok\nVERDICT: APPROVE' }), 'block', 'no fingerprint named: said as well')
      } finally { rmSync(broken, { recursive: true, force: true }); r.write('src/features/expert/a.ts', 'two\n') }
      writeFileSync(join(tree, 'src/features/expert/a.ts'), 'edited after the review\n')
      assert.equal(hook('audit', { last_assistant_message: `ok\nFILE: src/features/expert/a.ts - reviewed\nVERDICT: APPROVE\nFINGERPRINT: ${there}` }), 'block', 'content no checkout holds any more')
    } finally { rmSync(tree, { recursive: true, force: true }); r.run('worktree', 'prune') }
    const viaApp = (...rows) => { writeFileSync(transcript, rows.join('\n') + '\n'); return hook('audit', { last_assistant_message: '', agent_transcript_path: transcript }) }
    viaApp(handback('APPROVE'), handback('REJECT'), JSON.stringify({ type: 'user', message: { content: 'delivered' } }))
    assert.equal(stored('audit').verdict, 'REJECT', 'the newest report counts')
    assert.equal(viaApp(handback('APPROVE'), row({ type: 'text', text: 'I changed my mind, more to check.' })), 'block', 'an older approval is not reused')
    assert.equal(stored('audit').verdict, 'REJECT')
    const early = row({ type: 'text', text: `VERDICT: APPROVE\nFINGERPRINT: ${id()}` })
    assert.equal(viaApp(early, row({ type: 'tool_use', name: 'Bash', input: { command: 'ls' } })), 'block', 'a verdict written before more work is not final')
    assert.equal(stored('audit').verdict, 'REJECT')
  } finally { r.done() }
})
test('audit verdict: 30 slow checkouts are searched in time, wherever the reviewed one stands', async () => {
  const paths = Array.from({ length: 30 }, (_, i) => `/w/tree-${i}`)
  const slow = (path) => new Promise((done, fail) => {
    if (path === paths[3]) return // hangs
    setTimeout(() => (path === paths[4] ? fail(new Error('unreadable')) : done(path === paths[29] ? 'wanted' : 'other')), 40)
  })
  // One after the other: 30 x 40 ms, and never past the one that hangs.
  assert.deepEqual(await heldElsewhere('wanted', paths, { idOf: slow, limitMs: 900 }), { found: true, late: false, path: paths[29] })
  assert.deepEqual(await heldElsewhere('nobody', paths.slice(5), { idOf: slow, limitMs: 900 }), { found: false, late: false })
  assert.deepEqual(await heldElsewhere('nobody', paths, { idOf: slow, limitMs: 400 }), { found: false, late: true })
})
test('audit verdict: the checkout the auditor worked in is asked first', () => {
  assert.deepEqual(namedFirst(['/w/a', '/w/tree', '/w/tree-2'], '{"command":"cd /w/tree-2 && git diff"}'), ['/w/tree-2', '/w/a', '/w/tree'])
  assert.deepEqual(namedFirst(['C:/w/a', 'C:/w/b'], JSON.stringify({ command: 'cd C:\\w\\b' })), ['C:/w/b', 'C:/w/a'])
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

const API = `router = APIRouter(
    prefix="/api/v1/cases",  # every case
    dependencies=[Depends(require_auth)],
)
class Ask(BaseModel):
    question: str
class Answer(BaseModel):
    """What the caller gets."""
    text: str
    score: float | None = None

@router.post("/{case_id}/ask", response_model=Answer)
def ask(case_id: str, body: Ask, service: AskService = Depends(get_ask_service)) -> Answer:
    return service.ask(case_id, body)
`
const PROJECT = {
  'backend/app/api/cases.py': API,
  'backend/app/settings.py': 'x = int(os.getenv("VETMIND_LIMIT", "5"))\ny = int(os.getenv("VETMIND_TTL", str(15 * 60)))\n',
  'backend/.env.example': '# VETMIND_LIMIT=5\n# VETMIND_TTL=900\n',
  'src/features/cases/routes.tsx': "dualRoutes('vakalar', 'cases', <X />)",
  'src/features/cases/List.tsx': 'export const List = 1\n',
  'package.json': '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"8.4.2"}}',
  'README.md': '# App\nVite 8, start with `npm run dev`.\n\n| `/vakalar` | cases |\n\n| Method | Path |\n|---|---|\n| POST | `/cases/{id}/ask` |\n\n| `VETMIND_LIMIT` | `5` | limit |\n| `VETMIND_TTL` | `900` | seconds |\n',
  'CHANGELOG.md': '## [Yayımlanmadı]\n',
  'docs/ARCHITECTURE_MAP.md': '`backend/app/api/`\n',
  'docs/modularization.md': '  features/\n    cases/  # cases\n  shared/\n',
  'docs/engineering/SYSTEM.md': '`auditor`\n',
  '.claude/agents/auditor.md': '---\nname: auditor\ndescription: reviews\n---\nbody\n',
}
/** Applies edits to a small project and returns what the documentation check says. */
function docsAfter(edits, message = 'fix: change') {
  const r = repo(PROJECT)
  try {
    for (const [path, edit] of Object.entries(edits)) r.write(path, typeof edit === 'function' ? edit(PROJECT[path]) : edit)
    r.run('add', '-A'); r.run('commit', '-qm', message, '--allow-empty')
    const { wrong, decide, reason } = docs({ cwd: r.dir })
    return { wrong: wrong.join('\n'), decide: decide.join('\n'), reason }
  } finally { r.done() }
}
const swap = (a, b) => (text) => { assert.ok(text.includes(a), a); return text.replace(a, b) }
const QUIET = { wrong: '', decide: '', reason: null }

test('docs: reads endpoints from the routers and from each way a document writes them', () => {
  const tree = { paths: ['backend/app/api/cases.py'], text: () => API }
  assert.deepEqual([...endpoints(tree).keys()], ['POST /api/v1/cases/{}/ask'])
  assert.deepEqual(endpointsNamed('| GET / PUT | `/a/{id}` · `/b?x=1` |\ncall `POST /c/{n}/d`.').map((e) => `${e.method} ${e.path}`), ['GET /a/{}', 'GET /a/b', 'PUT /a/{}', 'PUT /a/b', 'POST /c/{}/d'])
})
test('docs: refactoring, styles and a new answer field ask for nothing', () => {
  assert.deepEqual(docsAfter({}), QUIET)
  assert.deepEqual(docsAfter({ 'backend/app/api/cases.py': swap('return service.ask(case_id, body)', 'answer = service.ask(case_id, body)\n    return answer') }, 'refactor: ask'), QUIET)
  assert.deepEqual(docsAfter({ 'backend/app/api/cases.py': swap('service: AskService = Depends(get_ask_service)', 'asker: Asker = Depends(get_asker)') }), QUIET)
  assert.deepEqual(docsAfter({ 'backend/app/api/cases.py': swap('    text: str\n', '    text: str\n    language: str = "tr"\n') }), QUIET)
  assert.deepEqual(docsAfter({ 'src/features/cases/List.tsx': 'export const List = 2\n' }), QUIET)
})
test('docs: a changed contract of a documented endpoint names the document', () => {
  for (const edit of [
    swap('case_id: str, body', 'case_id: str, draft: bool, body'), // parameter
    swap('question: str', 'question: str\n    language: str'), // request field
    swap('    text: str\n', ''), // answer field removed
    swap('score: float | None = None', 'score: str | None = None'), // answer field retyped
    swap('response_model=Answer)', 'response_model=Answer, status_code=202)'),
  ]) assert.match(docsAfter({ 'backend/app/api/cases.py': edit }).decide, /POST \/api\/v1\/cases\/\{\}\/ask .*-> README\.md/)
  const updated = docsAfter({ 'backend/app/api/cases.py': swap('question: str', 'question: str\n    language: str'), 'README.md': (t) => `${t}\nThe question has a language.\n` })
  assert.deepEqual(updated, QUIET)
})
test('docs: a declaration needs a reason, and never covers a false statement', () => {
  const edit = { 'backend/app/api/cases.py': swap('question: str', 'question: str\n    trace: str') }
  assert.equal(docsAfter(edit, 'fix: x\n\nDocs-impact: none').reason, null)
  assert.equal(docsAfter(edit, 'fix: x\n\nDocs-impact: none - internal tracing field').reason, 'internal tracing field')
  const moved = docsAfter({ 'backend/app/api/cases.py': swap('/ask"', '/question"') }, 'fix: x\n\nDocs-impact: none - only a rename')
  assert.match(moved.wrong, /README\.md:\d+: no endpoint POST \/cases\/\{\}\/ask/)
  assert.match(moved.wrong, /new endpoint POST \/api\/v1\/cases\/\{\}\/question is in no document/)
})
test('docs: a new feature needs its documents', () => {
  const page = { 'src/features/pacs/routes.tsx': "dualRoutes('pacs', 'pacs', <P />)" }
  const bare = docsAfter(page, 'feat: pacs page')
  assert.match(bare.wrong, /page \/pacs is not in the route table/)
  assert.match(bare.wrong, /src\/features\/pacs\/ is not described/)
  assert.match(bare.decide, /CHANGELOG\.md/)
  const complete = { ...page, 'README.md': (t) => `${t}| \`/pacs\` | studies |\n`, 'docs/modularization.md': swap('  shared/', '    pacs/  # studies\n  shared/'), 'CHANGELOG.md': (t) => `${t}- PACS page\n` }
  assert.deepEqual(docsAfter(complete, 'feat: pacs page'), QUIET)
})
test('docs: settings and their defaults follow the code', () => {
  const settings = 'backend/app/settings.py'
  assert.match(docsAfter({ [settings]: (t) => `${t}z = os.getenv("VETMIND_NEW", "1")\n` }).wrong, /VETMIND_NEW is in no document/)
  assert.deepEqual(docsAfter({ [settings]: (t) => `${t}z = os.getenv("VETMIND_NEW", "1")\n`, 'backend/.env.example': (t) => `${t}# VETMIND_NEW=1\n` }), QUIET)
  assert.match(docsAfter({ [settings]: swap('"VETMIND_LIMIT", "5"', '"VETMIND_LIMIT", "9"') }).wrong, /default of VETMIND_LIMIT is "9" in the code, not "5"/)
  assert.match(docsAfter({ [settings]: swap('15 * 60', '30 * 60') }).wrong, /default of VETMIND_TTL is "1800" in the code, not "900"/)
  assert.match(docsAfter({ [settings]: 'x = 1\n' }).wrong, /nothing reads the setting VETMIND_LIMIT/)
})
test('docs: outdated, contradictory and copied statements', () => {
  const add = (line) => docsAfter({ 'README.md': (t) => `${t}\n${line}\n` }, 'docs: x').wrong
  assert.match(add('Uses Vite 5.'), /says Vite 5, package\.json has 8/)
  assert.match(add('Run `npm run start`.'), /no script "start"/)
  assert.equal(add('Run `npm run -s dev`.'), '')
  assert.match(add('See `src/pages/Home.tsx`.'), /src\/pages\/Home\.tsx does not exist/)
  assert.match(add('[guide](docs/GUIDE.md)'), /docs\/GUIDE\.md does not exist/)
  assert.equal(add('`src/pages/Home.tsx` was removed. `api/cases.py` serves cases.'), '')
  const computed = { 'backend/app/settings.py': (t) => `${t}z = os.getenv("VETMIND_WHERE") or fallback()\n`, 'README.md': (t) => `${t}| \`VETMIND_WHERE\` | \`here\` |\n`, 'docs/OTHER.md': '| `VETMIND_WHERE` | `there` |\n' }
  assert.match(docsAfter(computed).wrong, /default of VETMIND_WHERE is "there" here and "here" in README\.md/)
  const passage = 'A long explanation that somebody copies into a second document, where the two copies will slowly stop saying the same thing about the product.'
  assert.match(docsAfter({ 'README.md': (t) => `${t}\n${passage}\n`, 'docs/OTHER.md': `${passage}\n` }).wrong, /repeats a passage of/)
  assert.deepEqual(docsAfter({ 'docs/arsiv/OLD.md': 'Vite 5, `src/pages/Home.tsx`, VETMIND_GONE\n' }), QUIET)
})
test('docs: an ignored folder that a worktree links to is no false statement', () => {
  const r = repo({ '.gitignore': 'backend/.venv\n', 'README.md': 'The tests use `backend/.venv`.\n', 'backend/app/a.py': 'x = 1\n', 'package.json': '{}' })
  mkdirSync(join(r.dir, 'elsewhere'))
  symlinkSync(join(r.dir, 'elsewhere'), join(r.dir, 'backend/.venv'), 'junction') // no admin right needed on Windows
  try { assert.deepEqual(docs({ cwd: r.dir }).wrong, []) } finally { r.done() }
})
test('docs: agents and skills are described, and a changed one is looked at', () => {
  assert.match(docsAfter({ '.claude/agents/helper.md': '---\nname: helper\ndescription: helps\n---\n' }).wrong, /helper\.md is not described/)
  assert.match(docsAfter({ '.claude/agents/auditor.md': swap('description: reviews', 'description: reviews everything') }).decide, /auditor\.md/)
  assert.deepEqual(docsAfter({ '.claude/agents/auditor.md': swap('body', 'a better body') }), QUIET)
})
test('docs: the command fails on both kinds, and verify runs it', () => {
  const r = repo(PROJECT)
  const call = (branch = '') => spawnSync('node', ['scripts/quality/docs.mjs'], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, GITHUB_HEAD_REF: branch } })
  try {
    for (const f of ['docs', 'lib', 'app-map', 'integrity']) r.write(`scripts/quality/${f}.mjs`, readFileSync(join(ROOT, `scripts/quality/${f}.mjs`), 'utf8'))
    r.run('add', '-A'); r.run('commit', '-qm', 'scripts'); r.run('update-ref', 'refs/remotes/origin/main', 'HEAD')
    assert.equal(call().status, 0, call().stderr)
    r.write('src/features/cases/List.tsx', 'export const List = 2\n')
    assert.equal(call('fix/a').status, 0)
    assert.match(call('feat/a').stdout, /CHANGELOG\.md/) // the branch name CI passes
    r.write('backend/app/api/cases.py', API.replace('question: str', 'question: str\n    trace: str'))
    assert.equal(call().status, 1)
    r.run('commit', '-qam', 'fix: x\n\nDocs-impact: none - internal tracing field')
    assert.equal(call().status, 0, call().stdout)
    r.write('README.md', `${PROJECT['README.md']}\nVite 5\n`)
    assert.equal(call().status, 1)
  } finally { r.done() }
  assert.ok(plan([file('src/shared/ui/Button.tsx')], { level: 'low' }, { e2e: false }).steps.some((s) => s.name === 'documentation'))
})

test('rules: each pattern must match a file, and nothing loads always by accident', () => {
  for (const [glob, path, yes] of [
    ['src/**/*.{ts,tsx}', 'src/a.ts', true], ['src/**/*.{ts,tsx}', 'src/a/b/c.tsx', true], ['src/**/*.{ts,tsx}', 'src/a.css', false],
    ['.claude/**', '.claude/rules/a.md', true], ['.claude/**', 'xclaude/a', false], ['src/*.ts', 'src/a/b.ts', false],
  ]) assert.equal(globPattern(glob).test(path), yes, `${glob} ${path}`)
  const rule = (paths) => docsAfter({ '.claude/rules/a.md': `---\npaths:\n${paths}---\n# A\n` }).wrong
  assert.equal(rule('  - "src/**/*.tsx"\n'), '')
  assert.match(rule('  - "src/**/*.tsx"\n  - "lib/**"\n'), /"lib\/\*\*" matches no file/)
  assert.match(docsAfter({ '.claude/rules/a.md': '# A\n' }).wrong, /needs a "paths:" list/)
  assert.match(docsAfter({ 'CLAUDE.md': 'x'.repeat(4501) }).wrong, /paid for in every session/)
  assert.equal(classify([file('.claude/rules/a.md')]).level, 'high', 'rules steer the agent, so they are reviewed like gates')
  assert.equal(classify([file('.ai-kit/config.json')]).level, 'high', 'this file says how much the agent may do by itself')
})
test('where: one term gives file, line and section, not the file', () => {
  const texts = {
    'backend/app/api/cases.py': API,
    'src/features/pacs/routes.tsx': "x\n...dualRoutes('pacs', 'pacs', <P />)",
    'src/features/pacs/Inbox.tsx': "a\nt('pacs.title')\nexport function Inbox() {}",
    'src/features/pacs/Inbox.test.tsx': 'export function Inbox() {}',
    'src/i18n/tr.json': '{\n  "pacs": {\n    "title": "Gelen \\"İşler\\""\n  }\n}', 'src/i18n/en.json': '{\n  "pacs": {\n    "title": "Received"\n  }\n}',
    'backend/app/settings.py': PROJECT['backend/app/settings.py'], 'backend/.env.example': PROJECT['backend/.env.example'],
    'README.md': '# A\n## B\n```\n# not a heading\n```\nPOST /cases/{id}/ask\n## C\nend',
  }
  const repository = { paths: Object.keys(texts), text: (p) => texts[p] ?? '' }
  const areas = { pacs: { paths: ['src/features/pacs/'], specs: ['e2e/pacs.spec.ts'] } }
  const ask = (term) => report(term, repository, areas)
  assert.match(ask('POST /cases/{id}/ask'), /cases\.py:12 {2}POST \/api\/v1\/cases\/\{\}\/ask[\s\S]*README\.md:2-6 {2}B/)
  assert.match(ask('gelen "işler'), /tr\.json:3 {2}pacs\.title[\s\S]*Inbox\.tsx:2 {2}pacs\.title[\s\S]*e2e\/pacs\.spec\.ts/)
  assert.match(ask('VETMIND_LIM'), /settings\.py:1 [\s\S]*\.env\.example:1 /)
  assert.match(ask('/pacs'), /routes\.tsx:2 {2}\/pacs/)
  assert.match(ask('inbox'), /Inbox\.tsx:3/)
  assert.doesNotMatch(ask('inbox'), /Inbox\.test/)
  assert.match(ask('nowhere'), /^nothing named/)
  // Every entry of the real files, against the parsed content: the same text stands under many keys.
  for (const path of ['src/i18n/tr.json', 'src/i18n/en.json']) {
    const json = readFileSync(join(ROOT, path), 'utf8')
    const lines = json.split('\n')
    const at = keyLines(json)
    let checked = 0
    const walk = (value, key, floor) => {
      for (const [k, v] of Object.entries(value)) {
        const full = key ? `${key}.${k}` : k
        const line = at.get(full)
        assert.ok(line > floor && lines[line - 1].includes(`${JSON.stringify(k)}:`), full)
        if (typeof v === 'string') { assert.ok(lines[line - 1].includes(JSON.stringify(v)), full); checked++ } else walk(v, full, line)
      }
    }
    walk(JSON.parse(json), '', 0)
    assert.ok(checked > 1000)
    assert.equal(new Set(at.values()).size, at.size, 'two keys never share a line')
  }
  assert.deepEqual(sections('# A\nx\n# B\nx x', (l) => l.includes('x')).map((s) => [s.title, s.from, s.to]), [['A', 1, 2], ['B', 3, 4]])
})
test('start snapshot: facts of this branch only, short, and silent on an untouched main', () => {
  const risk = { level: 'high' }
  const facts = { branch: 'feat/a', commits: ['1 feat: x'], files: [file('src/features/pacs/a.ts')], risk, receipt: { result: 'quick' }, audit: null, notes: '' }
  assert.equal(brief({ ...facts, commits: [], files: [] }), '')
  assert.match(brief(facts), /feat\/a: 1 commit[\s\S]*src\/features\/pacs 1[\s\S]*exact content: quick\. Audit: not done/)
  assert.ok(brief({ ...facts, commits: Array(500).fill('c'.repeat(300)), notes: 'n'.repeat(9000) }).length <= 4000)
  const progress = '# P\n## Current batch: `feat/a`\nnext: b\n## Open work\nsecret'
  assert.equal(batchNotes(progress, 'feat/a'), 'next: b')
  for (const branch of ['feat/ab', 'main', '']) assert.equal(batchNotes(progress, branch), '', branch)
  assert.match(brief({ ...facts, notes: '', uncommitted: ['src/x.ts'], others: ['feat/z'] }), /Not committed: src\/x\.ts\n.*feat\/z[\s\S]*No notes for this branch[\s\S]*failed attempts[\s\S]*next step/)
  const r = repo({ 'src/a.ts': 'one\n', 'AUTONOMOUS_PROGRESS.md': progress })
  try {
    for (const path of ['scripts/quality/lib.mjs', 'scripts/quality/parallel.mjs', '.claude/hooks/session.mjs']) r.write(path, readFileSync(join(ROOT, path), 'utf8'))
    r.run('add', '-A'); r.run('commit', '-qm', 'gates'); r.run('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const start = (source) => spawnSync('node', [join(r.dir, '.claude/hooks/session.mjs'), 'start'], { input: JSON.stringify({ session_id: 's', source }), encoding: 'utf8' })
    assert.equal(start('startup').stdout, '')
    r.run('switch', '-qc', 'feat/a'); r.write('src/a.ts', 'two\n'); r.write('CV.pdf', 'private'); r.run('commit', '-qam', 'feat: two')
    const out = JSON.parse(start('compact').stdout).hookSpecificOutput
    assert.equal(out.hookEventName, 'SessionStart')
    assert.match(out.additionalContext, /feat: two[\s\S]*Checks on this exact content: none[\s\S]*next: b/)
    assert.doesNotMatch(out.additionalContext, /\(root\)|secret/)
  } finally { r.done() }
})

test('worktrees: hooks judge the checkout the work is in', () => {
  const r = repo({ 'src/a.ts': 'one\n' })
  const other = `${r.dir}-tree`
  try {
    r.run('worktree', 'add', '-q', '-b', 'feat/b', other)
    const real = r.run('-C', other, 'rev-parse', '--show-toplevel').trim()
    assert.equal(checkoutOf(other, r.dir), real)
    assert.equal(checkoutOf(tmpdir(), r.dir), r.dir, 'another folder is not ours')
    assert.equal(checkoutOf('/does/not/exist', r.dir), r.dir)
    assert.equal(checkoutOf(undefined, r.dir), r.dir)
    writeFileSync(join(other, 'src/a.ts'), 'two\n')
    assert.deepEqual(changedFiles({ cwd: checkoutOf(other, r.dir) }).map((f) => f.path), ['src/a.ts'])
    assert.deepEqual(changedFiles({ cwd: r.dir }), [])
  } finally { rmSync(other, { recursive: true, force: true }); r.done() }
})
test('parallel: shared files, real conflicts and claimed paths', () => {
  const r = repo({ 'src/a.ts': '1\n2\n3\n4\n5\n6\n7\n8\n9\n', 'src/b.ts': 'x\n' })
  const trees = ['b', 'c', 'd'].map((n) => `${r.dir}-${n}`)
  const commit = (dir, path, text) => { writeFileSync(join(dir, path), text); r.run('-C', dir, 'commit', '-qam', 'x') }
  try {
    trees.forEach((dir, i) => r.run('worktree', 'add', '-q', '-b', `feat/${'bcd'[i]}`, dir))
    commit(trees[0], 'src/a.ts', 'B\n2\n3\n4\n5\n6\n7\n8\n9\n')
    commit(trees[1], 'src/a.ts', '1\n2\n3\n4\n5\n6\n7\n8\nC\n')
    commit(trees[2], 'src/a.ts', 'D\n2\n3\n4\n5\n6\n7\n8\n9\n')
    writeFileSync(join(trees[2], 'src/b.ts'), 'not committed\n')
    const { trees: all, pairs } = overview(r.dir)
    const pair = (a, b) => pairs.find((p) => p.a.branch === a && p.b.branch === b)
    assert.deepEqual([pair('feat/b', 'feat/c').shared, pair('feat/b', 'feat/c').conflicts], [['src/a.ts'], []])
    assert.deepEqual(pair('feat/b', 'feat/d').conflicts, ['src/a.ts'])
    assert.deepEqual(pair('main', 'feat/b').shared, [])
    assert.deepEqual(claimed(['src/b.ts'], all), [{ branch: 'feat/d', files: ['src/b.ts'] }])
    assert.deepEqual(claimed(['src/bb'], all), [])
  } finally { for (const dir of trees) rmSync(dir, { recursive: true, force: true }); r.done() }
})
test('parallel: edits not committed yet are merged too, not called clean', () => {
  const r = repo({ 'src/a.ts': '1\n2\n3\n' })
  const trees = ['b', 'c'].map((n) => `${r.dir}-${n}`)
  try {
    trees.forEach((dir, i) => r.run('worktree', 'add', '-q', '-b', `feat/${'bc'[i]}`, dir))
    writeFileSync(join(trees[0], 'src/a.ts'), 'B\n2\n3\n')
    writeFileSync(join(trees[1], 'src/a.ts'), 'C\n2\n3\n')
    const before = trees.map((dir) => r.run('-C', dir, 'status', '--porcelain'))
    const pair = overview(r.dir).pairs.find((p) => p.a.branch === 'feat/b' && p.b.branch === 'feat/c')
    assert.deepEqual([pair.shared, pair.conflicts], [['src/a.ts'], ['src/a.ts']])
    assert.deepEqual(trees.map((dir) => r.run('-C', dir, 'status', '--porcelain')), before, 'nothing is written to either checkout')
    assert.deepEqual(r.run('-C', trees[0], 'stash', 'list'), '', 'no stash entry is left behind')
    assert.match(conflicts('0123456789abcdef0123456789abcdef01234567', 'HEAD', r.dir)[0], /^unknown: /, 'a commit git does not know is not clean')
    // A merge in progress: the uncommitted state cannot be snapshot, so the pair is unknown, and nothing throws.
    r.run('-C', trees[1], 'commit', '-qam', 'c'); r.run('-C', trees[0], 'commit', '-qam', 'b')
    assert.throws(() => r.run('-C', trees[0], 'merge', '-q', 'feat/c'), 'the two edits conflict')
    const stuck = overview(r.dir).pairs.find((p) => p.a.branch === 'feat/b' && p.b.branch === 'feat/c')
    assert.match(stuck.conflicts[0], /^unknown: /)
  } finally { for (const dir of trees) rmSync(dir, { recursive: true, force: true }); r.done() }
})
test('where: a file answers with its outline', () => {
  assert.match(outline('a.py', 'import x\n\ndef one():\n    pass\n\nclass Two:\n    async def three(self):\n        def inner():\n            pass\n'), /3-5 {2}def one[\s\S]*6-6 {2}class Two[\s\S]*7-10 {2}.*async def three/)
  assert.match(outline('a.tsx', 'export function A() {\n  const go = useCallback(() => {}, [])\n  const n = 1\n}\n'), /1-1 {2}export function A\(\) \{\n {2}2-5 {4}const go/)
  assert.match(outline('a.md', '# A\ntext\n## B\n'), /1-2 {2}A\n {2}3-4 {2}B/)
  assert.doesNotMatch(outline('a.py', 'def one():\n    def inner():\n        pass\n'), /^ {2}3-/m)
})
test('compaction: the hook prints what the summary must keep, also without input', () => {
  const out = spawnSync('node', [join(ROOT, '.claude/hooks/session.mjs'), 'compact'], { input: '', encoding: 'utf8' })
  assert.equal(out.status, 0, out.stderr)
  for (const part of [/approval/, /failed/, /file:line/, /verified/, /next/]) assert.match(out.stdout, part)
  assert.ok(out.stdout.length < 2000)
})
test('browser tests: a running development server keeps its ports and the tests take others', async () => {
  const without = (...taken) => choosePorts(async (port) => !taken.includes(port))
  assert.deepEqual(await without(), { api: 8000, web: 5173, moved: false })
  for (const taken of [8000, 5173]) assert.deepEqual(await without(taken), { api: 8040, web: 5240, moved: true })
  assert.deepEqual(await without(8000, 5240), { api: 8041, web: 5241, moved: true })
  await assert.rejects(choosePorts(async () => false), /No free ports/)
})
test('browser tests: a port is taken, however its server listens', async () => {
  for (const host of ['127.0.0.1', '0.0.0.0', '::']) {
    const server = createServer()
    const port = await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, () => resolve(server.address().port)))
    try {
      assert.equal(await isFree(port), false, host)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
    assert.equal(await isFree(port), true, `${host}, closed`)
  }
})
test('verify: the auth-on browser run never uses the auth-off servers passed in', () => {
  assert.deepEqual(protectedE2eEnv({}), { E2E_PROTECTED: '1' }) // Playwright starts its own auth-on pair
  assert.equal(protectedE2eEnv({ E2E_NO_WEBSERVER: '1', E2E_API_URL: 'http://127.0.0.1:8010/api/v1' }), null)
  assert.deepEqual(
    protectedE2eEnv({ E2E_NO_WEBSERVER: '1', E2E_PROTECTED_BASE_URL: 'http://127.0.0.1:5176', E2E_PROTECTED_API_URL: 'http://127.0.0.1:8011/api/v1' }),
    { E2E_PROTECTED: '1', E2E_BASE_URL: 'http://127.0.0.1:5176', E2E_API_URL: 'http://127.0.0.1:8011/api/v1' },
  )
})
