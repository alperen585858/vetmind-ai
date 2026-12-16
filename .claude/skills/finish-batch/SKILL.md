---
name: finish-batch
description: The closing procedure for a batch of work - full checks, documentation, independent audit, pull request, merge rules. Use when the implementation of a batch or a single critical fix is complete, before opening or merging a pull request, or when asked to verify, audit, ship or finish work. Not for checks between steps (npm run verify -- --quick).
allowed-tools: Bash(node scripts/quality/verify.mjs --status) Bash(git log *) Bash(git diff *) Bash(true)
---
State when this skill loaded:

!`node scripts/quality/verify.mjs --status`

!`git log --oneline --no-merges -20 origin/main..HEAD || true`

!`git diff --stat=100 origin/main...HEAD || true`

## Steps, once for the whole batch
1. Compare the work with the acceptance criteria written at the start. Missing parts are built now or named as missing.
2. `npm run verify`. It picks the checks from the diff and prints the risk; UI changes run in a real browser. Add the benchmarks the batch can affect. Fix causes, not symptoms: a failing gate is not skipped, and a wrong gate is fixed in its own commit with a `Gate-change: <why>` line.
3. Documentation: `verify` names the documents a changed endpoint, setting, page, module or agent affects. Update those from the code, and nothing else. If none needs it, commit with `Docs-impact: none - <why>`.
4. Medium or high risk: the `auditor` agent reviews. Give it the owner's request and the criteria, never your opinion of the result. Fix what it rejects, then verify and audit again: any code edit voids both.
5. Rewrite the "Current batch" part of `AUTONOMOUS_PROGRESS.md`.
6. Push, open one pull request for the batch, and go on with the next work: no `--watch`, polling or sleep. Look at CI once at the next milestone. Read the log of a red check before changing anything.
7. Merge only when every check is green and the audit approved exactly this content. Where the owner asked to approve, wait for their own words in chat.

Report what was verified, what was not, and what is uncertain.
