# VetMind AI

Veterinary teleradiology. React/TypeScript in `src/`, FastAPI modular monolith in `backend/app/` (wired in `container.py`), PostgreSQL/SQLite. Layout: `docs/modularization.md`. Open work: `AUTONOMOUS_PROGRESS.md`. If a doc and the code disagree, the code is right.

## Work in batches
Related changes form one batch: one branch, one pull request, one commit per logical step. A critical fix is a batch of its own.
- **While building:** implement first. Run the single tests of what you touch and `npm run verify -- --quick` (seconds) before a commit. No full suite, audit, push or CI wait between steps; continue with the next step on the same branch.
- Keep a batch reviewable: start a new one when the next step is unrelated or the diff gets too large to review well. Sign-in, access, migrations and clinical behaviour are not mixed with unrelated work.
- Never wait for CI: no `gh pr checks --watch`, polling or sleep. Push, start the next work at once on another branch or worktree, and look at CI once at a natural milestone. Fix red checks then; merge only when all are green. Report a blocker at once, and say which work is only quick-checked.

**At the start:** branch (`fix/`, `feat/`, `chore/`, `docs/`) and write down the acceptance criteria. For a bug, reproduce it first and write the test that fails. Build the smallest change that fixes the cause.

**At the end, once:** the `finish-batch` skill has the procedure: full checks, documentation, audit, one pull request. The merge hook refuses unless every check is green and the review approved exactly this content.

A full backend suite or a repository-wide scan is not for a small change.

Report what was verified, what was not, and what is uncertain. "Not finished" is a fine answer; a false "done" is not. If a gate is wrong, fix the gate in its own commit with a `Gate-change: <why>` line; never go around it.

## Choosing how to work
Decide this yourself; the owner does not pick models, skills, agents or an order of work.
- **Smallest thing that works:** a few tool calls need no skill and no agent. Larger work goes: criteria, `investigate`, implement, `finish-batch`.
- **Understanding before reading:** for how something works, why it fails or what a change touches, run `investigate` before you open source files, one question per run; unrelated questions are separate runs. Then open only the lines you will edit or must confirm. Two or more independent pieces: `parallel-work` first. Do not ask a question again that this conversation or the batch notes already answer.
- **Model for an agent** (the `model` parameter): `haiku` with `Explore` to find, trace or list; `sonnet` for why something happens, what could go wrong, and code from a clear brief (`investigate` and the auditor use it); `opus` for architecture, a cause that two attempts missed, or a conflict between two answers. Move up one step, passing on what is known, when an answer has no `file:line` for its main claim, or marks an open point as DECIDING. Never move down for sign-in, access, migrations or clinical behaviour. A claim you will act on is checked in the code, whichever model made it.
- **Your own model** is the owner's setting. Say so in one line if a task clearly needs another.
- **Reading:** first `npm run -s where -- <file path>` for an outline, then the lines that matter. A failed command shows only part of a long output, and its last lines can be missing. So send long tests, builds and logs to a scratch file: `cmd > f 2>&1; echo "exit $?"; grep -nE "FAIL|Error|not ok" f | head -40; tail -20 f`. Search that file before running the command again.

## Finding things
`npm run -s where -- <term>` gives file and line for an endpoint, setting, page, screen text, definition or document section. Use it before opening a large file: README, the translation files and `settings.py` are read by section, not whole. Conventions for an area load from `.claude/rules/` when you open its files.

## Never
- Real patient data, DICOM files or secrets in git, logs or outside services. Real VRM cases stay on this machine.
- AI output shown as a clinical conclusion, or a report approved by anyone but a specialist. Approved versions do not change.
- A query on case data without the clinic scope in `backend/app/auth/tenancy.py`.
- New paid services, API keys or dependencies without the owner's yes.
