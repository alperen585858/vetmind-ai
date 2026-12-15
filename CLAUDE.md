# VetMind AI

Veterinary teleradiology. React/TypeScript in `src/`, FastAPI modular monolith in `backend/app/` (wired in `container.py`), PostgreSQL/SQLite. Layout: `docs/modularization.md`. Open work: `AUTONOMOUS_PROGRESS.md`. If a doc and the code disagree, the code is right.

## Work in batches
Related changes form one batch: one branch, one pull request, one commit per logical step. A critical fix is a batch of its own.
- **While building:** implement first. Run the single tests of what you touch and `npm run verify -- --quick` (seconds) before a commit. No full suite, audit, push or CI wait between steps; continue with the next step on the same branch.
- Keep a batch reviewable: start a new one when the next step is unrelated or the diff gets too large to review well. Sign-in, access, migrations and clinical behaviour are not mixed with unrelated work.
- While CI runs on a finished batch, start the next one on a branch from it. Report a blocker at once, and say which work is only quick-checked.

**At the start:** branch (`fix/`, `feat/`, `chore/`, `docs/`) and write down the acceptance criteria. For a bug, reproduce it first and write the test that fails. Build the smallest change that fixes the cause.

**At the end, once:** the `finish-batch` skill has the procedure: full checks, documentation, audit, one pull request. The merge hook refuses unless every check is green and the review approved exactly this content.

Use one agent by default; a full backend suite or a repository-wide scan is not for a small change.

Report what was verified, what was not, and what is uncertain. "Not finished" is a fine answer; a false "done" is not. If a gate is wrong, fix the gate in its own commit with a `Gate-change: <why>` line; never go around it.

## Finding things
`npm run -s where -- <term>` gives file and line for an endpoint, setting, page, screen text, definition or document section. Use it before opening a large file: README, the translation files and `settings.py` are read by section, not whole. A question that needs many files goes to the `investigate` skill, which returns only the answer. Conventions for an area load from `.claude/rules/` when you open its files.

## Never
- Real patient data, DICOM files or secrets in git, logs or outside services. Real VRM cases stay on this machine.
- AI output shown as a clinical conclusion, or a report approved by anyone but a specialist. Approved versions do not change.
- A query on case data without the clinic scope in `backend/app/auth/tenancy.py`.
- New paid services, API keys or dependencies without the owner's yes.
