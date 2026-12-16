# Progress

Short state for the next session; git history has the details. Rewrite it, do not append. Full log until 2026-12-15: `docs/arsiv/AUTONOMOUS_PROGRESS_2026-12-15.md`.

## State after 2026-12-15
PRs #333, #334 and #335 (documentation check, context, agent efficiency) are merged. No further infrastructure phase in this repository: reusable AI tooling is developed in the separate Starter Kit (owner, 2026-12-15). Next work here is product work.

Watch during real tasks, and write the result into `docs/engineering/LESSONS.md`; do not build more for it:
- Does a fresh session use `investigate` by itself? It did not with the old wording; the new wording is untested.
- Do the model rules hold? They rest on two questions.
- Does the compaction summary keep requirements, failed attempts and the next step? Not seen on a real compaction yet.
- Are tokens and interventions really lower? Not measured.

On hold by the owner: owner confirmation for merges that change gates; the critical-finding fix.

## Current batch: `feat/clinic-growth` (contains `feat/report-safety`, on top of PR #373)
Goal (owner, 2026-12-16): keep developing the product without stopping between batches; find ideas nobody asked for.
- The approval dialog quotes slips in the text itself: a side, level or size in the conclusion that the findings contradict, a species or sex that is not the patient's. It never blocks. Wording only; the words live in `app/llm/consistency.py`.
- It also shows the question the clinic asked.
- The sending vet sees how long similar reports took in the last 90 days (five reports or more).
- The clinic owner enters a radiologist's leave; automatic assignment skips them. They can enter their own in Settings (`feat/specialist-own-leave`). Going back to code from before this batch fails on accounts with a leave date (`ManagedUser` refuses unknown fields): clear the dates first.
- Clinics: the owner names the clinic once and new cases and reports carry it; a new clinic sees its first steps; the admin sees which clinics send fewer cases or none.
- Merged meanwhile: the kit activation (#374; set-up and limits: `docs/engineering/AI_KIT.md`) and the exact knowledge search (#375, reviewed afterwards). The first autopilot run is #377.
- Last package (`feat/case-outcome`): own dialogs, specialist leave, forgotten recheck reminder, outcome of the case. Day report: `docs/ENGINEERING_STATUS.md`. Case notes stay append-only on purpose. Later candidates: measurements kept with the case (#347).

## Open work
PACS first, in this order; each starts with a failing test, in a batch of its own:
- **P3, the warning never appears** after 24 hours or when the first images were uploaded by hand. Decide first whether this is intended.

Others:
1. #44: English interface still shows Turkish in places; PR #330 covers the new-case screens.
2. React 19 (draft PR #325): tests pass, but first load is 181.5 KB gzip against a budget of 160. Trim about 22 KB (for example split `tr.json` by page) or raise the budget on purpose.
3. Debt with a ratchet: mypy baseline (387), cross-feature imports (`scripts/quality/architecture-baseline.json`).
4. #130 / #183: evaluation on the VRM reference set. Real cases: local only, no model runs on the 8 GB Mac.
7. Tooling, reported by the Starter Kit session, not reproduced here; fix when these files change anyway: `conflicts()` in `parallel.mjs` reads an unknown commit as "merges cleanly"; `judgeRead` in `guard.mjs` does not recognise private folders inside a worktree.

## Needs a person
- PR #193 (several VLMs): its owner merges it.
- Dev database: patient groups "deneme" and "Pax" are ambiguous.
- GitHub: `main` has no branch protection; deferred by the owner to production readiness (2026-12-15), then a repository admin turns it on (`docs/engineering/SYSTEM.md`).

## Decisions to keep
- Who can be assigned a case has one source: `RadiologistAssigner.candidates()`, which uses `tenancy.can_access_owned`.
- No emails to pet owners (B2B product). Peer review never changes an approved report and stays hidden from the referring vet.
- Any radiologist may edit any revision lesson (shared team page).
