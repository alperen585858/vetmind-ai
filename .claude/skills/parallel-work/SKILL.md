---
name: parallel-work
description: Decides whether tasks can run at the same time and runs them in separate git worktrees, then integrates them. Use when a request holds two or more independent pieces of real work, when another checkout is already changing the repository, or before starting an agent that edits files. Not for one task, for reading, or for steps that need each other's result.
---
Checkouts in work now:

!`npm run -s parallel || true`

## Decide
1. For each task, list the files it will change. `npm run -s parallel -- <paths>` says whether another checkout already changes them.
2. Run two tasks one after the other when one needs the other's result, or both change:
   - the same file, or a function the other one calls;
   - the same contract: an endpoint and the screen that uses it;
   - a file everything touches: `src/i18n/*.json`, `CHANGELOG.md`, `README.md`, `container.py`, `settings.py`, `package-lock.json`;
   - database migrations: two new ones give two heads.
3. Parallel work pays off only when each task takes many minutes. For small ones, doing both in a row on one branch is faster.

## Run
- One branch and one worktree per task that edits. The first task stays with you; each other one goes to an agent with `isolation: "worktree"`, or a session of its own when the user wants to follow it. The brief names its files, what it must not touch and what done looks like.
- For your own second branch: `git worktree add -b <branch> .claude/worktrees/<name> origin/main`, then link `node_modules` and `backend/.venv` from the main checkout.
- Never switch the branch of a checkout somebody else works in, and never edit its files. The stash is shared by all worktrees: commit instead.
- Worktrees share the machine: run one full suite, one dev server and one browser test run at a time. Check results are shared by content, so the same code is not verified twice.

## Integrate
1. `npm run -s parallel` shows shared files and real merge conflicts before anything is merged.
2. Look at each result yourself. Merge the branches one at a time into the batch branch, the one others depend on first, then run the tests of both areas: a clean merge is not a working one.
3. Verify and audit the combined content once, with `finish-batch`.
4. Remove a worktree only when its branch is merged or pushed and `git status` there is clean.

A worktree keeps files apart. It is not a security boundary: every checkout has the same permissions.
