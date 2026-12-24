# Verification system

How a change gets from an idea to `main`, and what enforces each step. Daily rules are in `CLAUDE.md`; this page is for changing, auditing or removing the system.

| Step | Who | Enforced by |
|---|---|---|
| Criteria, risk, scope | main session (orchestrator and builder) | `scripts/quality/lib.mjs` sets the risk from the changed paths |
| Run the checks the change needs | `npm run verify` (tester) | receipt for the exact content; `Stop` hook returns unverified work once |
| Run the backend suite in about 5 minutes instead of 20 | `backend/scripts/parallel_tests.py` (used by `npm run verify`) | up to four parts at once, split like CI; a failed part, or one without tests, fails the run (files that all skip themselves are fine when another part ran tests); its whole output is kept in the temp folder |
| Quick checks inside a batch | `npm run verify -- --quick` | recorded as `quick`: the `Stop` hook lets the batch continue, the auditor rejects it, and it never replaces a full result |
| Regression proof | `verify.mjs` runs the changed tests on the old code | on a `fix/` branch, tests that also pass without the fix fail the run |
| Documentation | `scripts/quality/docs.mjs`, in `verify` and CI | fails when a document contradicts the code, or a changed contract has neither a document update nor a `Docs-impact:` line |
| Independent review, medium and high risk | `auditor` agent, other model, read-only | `SubagentStop` hook files its verdict for the fingerprint it names. An approval must name every changed code file as reviewed, or not reviewed with a reason; otherwise it is sent back once, then not filed. `--status` shows files left out. The hook checks that a file is named, not that it was read |
| CI | GitHub Actions | `Quality gates` job plus the existing suites |
| Merge | `gh pr merge` | `guard.mjs`: every check green and an approval of exactly this content |
| Workflow review | `engineering-auditor` skill, on request | numbers from `scripts/quality/metrics.mjs` |

Product discovery, bounded autonomous batches, reasoning, learning and experiments come from the Starter Kit: skills `improve-codebase`, `improve`, `design-interface`, `dashboard`, `hard-question`, `weigh-options`, `plan-work`, `optimize`, `remember`, `evolve-skills` and the agent `advisor`. `.claude/hooks/ai-kit.mjs` connects its hooks to these: [AI_KIT.md](AI_KIT.md).

Visible changes go through the `visual-design` skill: screenshots of the demo cases before and after (`e2e/visual/`), a proposal the owner approves, then the build. The kit's `design-interface` may measure and compare pages, but `visual-design` comes first, with its approval and demo data only, also in an `/improve` run (`.claude/rules/frontend.md`; an instruction, not a lock). It adds no gate, hook or package. Its guides are copies from two public projects; `.claude/skills/visual-design/SOURCES.md` names them and what was left out. `.mcp.json` offers the MCP server of the installed Playwright, for checkouts without a browser pane. Its list of local addresses is a default against mistakes, not a security boundary: Playwright does not apply it to redirects.

One agent was added, not five. Testing is deterministic, so a script does it better and for no tokens. Research is a step in the skill, not a standing agent.

**Fingerprint**: a hash of every changed code file against `origin/main`. Committing does not change it; editing one line does, and that voids the checks and the review. Receipts are in `.git/quality-gate/`, on this machine only.

## Risk
- **High**: sign-in and access, storage, migrations, DICOM intake, case, patient, report and approval services, CI, Docker, hooks and the gates themselves.
- **Medium**: other backend code, `src/shared`, case, patient, DICOM, reading room, report and care screens, or more than 80 changed lines.
- **Low**: small UI changes, tests, texts, dependency bumps (CI, npm-audit and pip-audit judge those).

## What the agent reads, and when
Everything in the context window costs tokens on every later request and competes for attention. So each thing loads when it is needed, through the mechanism Claude Code has for it.

| Loads | What | Mechanism |
|---|---|---|
| Always | purpose, batch rules, how to look things up, the "never" list | `CLAUDE.md`, limit 4500 characters, checked by `docs.mjs` |
| When a matching file is opened | conventions for frontend, backend, tests, gates | `.claude/rules/*.md` with `paths`; `docs.mjs` refuses a rule without paths or with a pattern that matches nothing |
| When a batch is finished | the closing procedure, with the current state filled in | `finish-batch` skill, with commands that run as it loads |
| On a question that needs many files | only the conclusion with evidence; the reading stays in a separate context | `investigate` skill: `context: fork` in the built-in Explore agent. `guard.mjs` gives that agent git reads of tracked files, the lookup and the Read tool without private paths; every other command, search or edit tool is refused, whoever starts it |
| On a term or a file path | file and line, a document section instead of the document, an outline with line ranges instead of the file | `npm run -s where -- <term>` |
| From a long command | exit code, failing lines and the end; everything else stays in a scratch file | a line in `CLAUDE.md`. `bashOutputMaxChars` is left alone on purpose: it also cuts failed output, see `LESSONS.md` |
| At start, resume and after compaction | branch, commits, state of checks and audit, and the notes of this batch | `SessionStart` hook, from git and the "Current batch" part of `AUTONOMOUS_PROGRESS.md`, with uncommitted files and other checkouts, at most 4000 characters |
| In the compaction summary | requirements in the owner's words, decisions, failed attempts, what was verified, next step | `PreCompact` hook: its output becomes the instructions for the summary |

The notes are shown only on the branch they name. After compaction `CLAUDE.md` and this snapshot come back by themselves; path rules return with the next matching file. The auditor gets `CLAUDE.md` and path rules like any agent, and nothing the builder wrote about the result except the repository itself.

To remove a part: delete its file; the lookup is also one line in `package.json`, the snapshot and the summary instructions one block each in `session.mjs`.

## How the agent chooses
- **Model.** Claude Code has no router. What it has: a `model` on an agent or a forked skill, and a `model` parameter when Claude starts an agent. `CLAUDE.md` says which kind of work gets which model and when to move up; measurements are in `LESSONS.md`. Claude cannot change the model of its own session; that is the owner's setting.
- **Skills.** Claude picks them from their descriptions, so each says what it is for and what it is not for. `CLAUDE.md` gives the order for larger work. There is no orchestrator.
- **Parallel work.** The `parallel-work` skill holds the rules for what may run at the same time. `npm run -s parallel` lists the checkouts, the files two of them change and whether git can merge them; `npm run -s parallel -- <paths>` says whether somebody already changes a path. New worktrees share `node_modules` and `backend/.venv` through `worktree.symlinkDirectories`.
- **Hooks in a worktree.** Claude Code runs hooks from the folder the session started in. `checkoutOf()` takes the worktree from the hook's input, so checks and snapshot are about the code being changed; an audit verdict counts for whichever checkout holds exactly the reviewed content. Receipts are keyed by content and shared: the same code is not verified twice.

Not enforced: model choice and parallel work are instructions. A hook could only count, not judge. A worktree separates files, not permissions, ports or the development database.

## Documentation check
Two questions, answered from the code and the diff; it never edits a document.

1. **Is it true?** Endpoints, settings and their defaults, file paths, links, npm scripts and major versions named in current documents must exist in the code. Two documents may not give one setting different defaults.
2. **What does this change mean for the documents?**

| Change | Needs |
|---|---|
| New endpoint | a row in an API table (README §12 or the feature's document) |
| Documented endpoint: path, parameters, request fields, access rule, status code; a response field removed or retyped | one of the documents that name it, or a declaration |
| New setting | `backend/.env.example` or a document. Removed setting: no document may still name it |
| Default of a documented setting; Docker services or ports; new npm script | one of the setup documents, or a declaration |
| New page, feature folder, backend package, agent or skill; a path rule needs patterns that match | README §11, `docs/modularization.md`, `docs/ARCHITECTURE_MAP.md`, this page |
| `feat` commit or branch that touches product code | a line under `[Yayımlanmadı]` in `CHANGELOG.md`, or a declaration |
| Function bodies, styles, tests, a new response field | nothing |

A declaration is a commit message line `Docs-impact: none - <why>`. It covers "needs a look", never a false statement, and the auditor judges the reason. Plans, research, results and `docs/arsiv/` describe one moment and are not checked.

Not seen: whether a sentence is right, response bodies built as plain dicts, behaviour that changes without a signature, and endpoints that were already undocumented when this began (README §12 points to the generated schema for those). The auditor reads the meaning.

## What asks the owner, what is refused
- **Asks**: merging a change to sign-in or access rules, or a migration that drops data; force push, hard reset, deleting branches or folders; destructive SQL, downgrade, restore, volume deletion; deploys, releases, copying to other machines; editing `.env` files, patient data folders or `.ai-kit/`; starting an autopilot run, accepting an entry for one, or activating a learned skill.
- **Refused**: pushing to `main`, skipping hooks, merging on red or pending CI or without the review, writing receipts by hand, local model runs.

## Limits
- The guard reads commands; it is not a sandbox. A script that hides what it does can get past it. CI and the branch rule below are the parts a local machine cannot bypass.
- **GitHub does not protect `main`.** Our account has no admin rights there. An admin should add a rule for `main`: require a pull request and the checks `Quality gates`, `Frontend`, `Backend unit suite`, `Backend regression gate`, `Backend on PostgreSQL`, `E2E`. Until then people without these hooks can push to it.
- Skipped, focused or deleted tests, raised timeouts, lowered floors and a grown mypy baseline fail CI without a `Gate-change:` line. Suppressions and edits to gate files are only shown to the reviewer: they are often right.
- The lookup agent's limits hold for the tools the guard sees (Bash, Read, Grep, Glob, Edit, Write). A connected MCP tool is not covered, and if the guard itself cannot start, Read, Grep and Glob stay open so that a person or the main agent can repair it. The main agent and the auditor can read private paths; rules, not the guard, keep them out.
- A CI check that was skipped by its own condition counts as green for the merge guard.
- Restoring or checking out a single file is not stopped, although it discards that file's edits.
- A quick result quiets the `Stop` hook, so a batch can be left unfinished without a reminder. Its changes still cannot merge without CI and, at medium or high risk, the audit.
- Unverified code left by an earlier session is not sent back by the `Stop` hook; the review and CI still see it.
- Two sessions in one folder share its state: the `Stop` hook can ask one to verify what the other edited, once.
- Git hooks apply to people only after `npm run hooks:install`.
- The auditor is a different model from the same provider, so some blind spots are shared (see LESSONS). Clinical correctness still needs a specialist.
- Passing these checks is not KVKK or medical device compliance.
- No background process runs. Reviews happen when asked for; only Dependabot and the weekly audits are scheduled.

## Turning it off
All of it: revert the merge commit, then `git config --unset core.hooksPath`. Only the agent hooks: delete `.claude/settings.json`. Only the CI job: remove `quality-gates` from `ci.yml`. The application does not depend on any of it.
