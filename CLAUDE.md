# VetMind AI

Veterinary teleradiology. React/TypeScript in `src/`, FastAPI modular monolith in `backend/app/` (wired in `container.py`), PostgreSQL/SQLite. Layout: `docs/modularization.md`. Open work: `AUTONOMOUS_PROGRESS.md`. Read other docs only when the task needs them; if a doc and the code disagree, the code is right.

## How a change is finished
1. Branch (`fix/`, `feat/`, `chore/`, `docs/`). Write down the acceptance criteria before coding. For a bug, reproduce it first and write the test that fails.
2. Build the smallest change that fixes the cause. Run single tests while working.
3. `npm run verify` picks the checks from the diff and prints the risk. UI changes run in a real browser; `e2e/app-map.json` lists routes, roles and flows.
4. Documentation is part of the change. `verify` names the documents a changed endpoint, setting, page, module or agent affects. Update those in the same PR, from the code, and nothing else; if none needs it, commit with `Docs-impact: none - <why>`. Internal refactoring needs neither.
5. Medium or high risk: the `auditor` agent reviews it. Give it the request and the criteria, not your opinion of the result. Fix what it rejects, verify again.
6. Pull request, green CI, merge. The merge hook refuses unless every check is green and the review approved exactly this content.

Report what was verified, what was not, and what is uncertain. "Not finished" is a fine answer; a false "done" is not. If a gate is wrong, fix the gate in its own commit with a `Gate-change: <why>` line; never go around it.

Use one agent by default. No repository-wide scans or full backend suite (5-6 min) for a small change; CI runs everything.

## Never
- Real patient data, DICOM files or secrets in git, logs or outside services. Real VRM cases stay on this machine.
- AI output shown as a clinical conclusion, or a report approved by anyone but a specialist. Approved versions do not change.
- A query on case data without the clinic scope in `backend/app/auth/tenancy.py`.
- New paid services, API keys or dependencies without the owner's yes.

## Good examples to copy
Backend service with tests: `backend/app/services/care_alerts.py`, `backend/tests/test_care_alerts.py`. Pure frontend logic with a test: `src/features/cases/lib/caseCsv.ts`. Browser test: `e2e/outage-states.spec.ts`. Do not copy imports between `src/features/*`; the remaining ones are debt in `scripts/quality/architecture-baseline.json`.
